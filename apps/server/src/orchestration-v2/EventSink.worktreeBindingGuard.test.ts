import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  withWorktreeBindingGuard,
  withWorktreeDeletionGuard,
} from "../workspace/worktreeDeletionGuard.ts";

const layerTestDatabase = SqlitePersistence.layerMemory;
const layerTestStores = Layer.merge(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provide(layerTestDatabase));
const layerTest = Layer.mergeAll(
  NodeServices.layer,
  layerTestDatabase,
  layerTestStores,
  EventSink.layer.pipe(Layer.provide(Layer.mergeAll(layerTestStores, layerTestDatabase))),
);

const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

function makeThread(threadId: ThreadId, now: DateTime.Utc, worktreePath: string | null) {
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make(`project:${threadId}`),
    title: `Thread ${threadId}`,
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    deletedAt: null,
  } satisfies OrchestrationV2AppThread;
}

function threadCreatedEvent(
  id: string,
  thread: OrchestrationV2AppThread,
  now: DateTime.Utc,
): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(id),
    type: "thread.created",
    threadId: thread.id,
    providerInstanceId,
    occurredAt: now,
    payload: thread,
  };
}

function threadUpdatedEvent(
  id: string,
  thread: OrchestrationV2AppThread,
  now: DateTime.Utc,
  update: { readonly title?: string; readonly worktreePath?: string | null },
): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(id),
    type: "thread.metadata-updated",
    threadId: thread.id,
    occurredAt: now,
    payload: { ...thread, ...update, updatedAt: now },
  };
}

const expectTimeout = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(Effect.timeoutOption("2 seconds"));

it.live("releases a provider batch binding guard after commit so deletion can proceed", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const worktreePath = path.join(process.cwd(), ".provider-batch-guard-commit");
    const thread = makeThread(ThreadId.make("thread:batch-guard-commit"), now, worktreePath);
    yield* sink.write({ events: [threadCreatedEvent("batch-guard-commit-created", thread, now)] });

    const committed = yield* expectTimeout(
      sink.withProviderBatch(
        sink.write({
          events: [
            threadUpdatedEvent("batch-guard-commit-updated", thread, now, {
              title: "committed",
            }),
          ],
        }),
      ),
    );
    assert.isTrue(Option.isSome(committed));

    const deletion = yield* expectTimeout(
      withWorktreeDeletionGuard([worktreePath], Effect.succeed("deleted")),
    );
    assert.isTrue(Option.isSome(deletion));
    if (Option.isSome(deletion)) assert.equal(deletion.value, "deleted");
  }).pipe(Effect.provide(layerTest)),
);

it.live("releases a provider batch binding guard after rollback so deletion can proceed", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const worktreePath = path.join(process.cwd(), ".provider-batch-guard-rollback");
    const thread = makeThread(ThreadId.make("thread:batch-guard-rollback"), now, null);
    yield* sink.write({
      events: [threadCreatedEvent("batch-guard-rollback-created", thread, now)],
    });
    const callerError = { _tag: "RollbackError" } as const;

    const failed = yield* expectTimeout(
      sink
        .withProviderBatch(
          Effect.gen(function* () {
            yield* sink.write({
              events: [
                threadUpdatedEvent("batch-guard-rollback-updated", thread, now, {
                  worktreePath,
                }),
              ],
            });
            return yield* Effect.fail(callerError);
          }),
        )
        .pipe(Effect.flip),
    );
    assert.isTrue(Option.isSome(failed));
    if (Option.isSome(failed)) assert.strictEqual(failed.value, callerError);

    const deletion = yield* expectTimeout(
      withWorktreeDeletionGuard([worktreePath], Effect.succeed("deleted")),
    );
    assert.isTrue(Option.isSome(deletion));
    if (Option.isSome(deletion)) assert.equal(deletion.value, "deleted");
  }).pipe(Effect.provide(layerTest)),
);

it.live("accepts repeated binding writes to the same canonical path in one provider batch", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const worktreePath = path.join(process.cwd(), ".provider-batch-guard-repeat");
    const aliasedPath = path.join(
      path.dirname(worktreePath),
      `${path.basename(worktreePath)}-alias`,
      "..",
      path.basename(worktreePath),
    );
    const thread = makeThread(ThreadId.make("thread:batch-guard-repeat"), now, worktreePath);
    yield* sink.write({ events: [threadCreatedEvent("batch-guard-repeat-created", thread, now)] });

    const repeated = yield* expectTimeout(
      sink.withProviderBatch(
        Effect.gen(function* () {
          const first = yield* sink.write({
            events: [
              threadUpdatedEvent("batch-guard-repeat-first", thread, now, { title: "first" }),
            ],
          });
          const second = yield* sink.write({
            events: [
              threadUpdatedEvent("batch-guard-repeat-second", thread, now, {
                title: "second",
                worktreePath: aliasedPath,
              }),
            ],
          });
          assert.lengthOf(first, 1);
          assert.lengthOf(second, 1);
        }),
      ),
    );
    assert.isTrue(Option.isSome(repeated));

    const deletion = yield* expectTimeout(
      withWorktreeDeletionGuard([worktreePath], Effect.succeed("deleted")),
    );
    assert.isTrue(Option.isSome(deletion));
    if (Option.isSome(deletion)) assert.equal(deletion.value, "deleted");
  }).pipe(Effect.provide(layerTest)),
);

it.live(
  "blocks deletion while a provider batch holds its binding guard and releases after commit",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const worktreePath = path.join(process.cwd(), ".provider-batch-guard-paused");
      const thread = makeThread(ThreadId.make("thread:batch-guard-paused"), now, null);
      yield* sink.write({
        events: [threadCreatedEvent("batch-guard-paused-created", thread, now)],
      });
      const written = yield* Deferred.make<void>();
      const releaseBatch = yield* Deferred.make<void>();
      const deleted = yield* Deferred.make<string>();

      const batch = yield* sink
        .withProviderBatch(
          Effect.gen(function* () {
            yield* sink.write({
              events: [
                threadUpdatedEvent("batch-guard-paused-updated", thread, now, {
                  worktreePath,
                }),
              ],
            });
            yield* Deferred.succeed(written, undefined);
            yield* Deferred.await(releaseBatch);
          }),
        )
        .pipe(Effect.timeoutOption("10 seconds"), Effect.forkScoped);
      yield* Deferred.await(written).pipe(
        Effect.timeoutOption("2 seconds"),
        Effect.map((result) => assert.isTrue(Option.isSome(result))),
      );

      const deletion = yield* withWorktreeDeletionGuard(
        [worktreePath],
        Deferred.succeed(deleted, "deleted").pipe(Effect.asVoid),
      ).pipe(Effect.forkScoped);
      const early = yield* Deferred.await(deleted).pipe(Effect.timeoutOption("200 millis"));
      assert.isTrue(Option.isNone(early));

      yield* Deferred.succeed(releaseBatch, undefined);
      const committed = yield* Fiber.join(batch);
      assert.isTrue(Option.isSome(committed));
      const finished = yield* Deferred.await(deleted).pipe(Effect.timeoutOption("2 seconds"));
      assert.isTrue(Option.isSome(finished));
      if (Option.isSome(finished)) assert.equal(finished.value, "deleted");
      yield* Fiber.join(deletion);
    }).pipe(Effect.provide(layerTest)),
);

it.live("protects a parent path added after a child path in one provider batch", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const root = path.join(process.cwd(), ".provider-batch-guard-overlap");
    const child = path.join(root, "api");
    const sibling = path.join(root, "web");
    const thread = makeThread(ThreadId.make("thread:batch-guard-overlap"), now, null);
    yield* sink.write({ events: [threadCreatedEvent("batch-guard-overlap-created", thread, now)] });
    const written = yield* Deferred.make<void>();
    const releaseBatch = yield* Deferred.make<void>();
    const deleted = yield* Deferred.make<string>();

    const batch = yield* sink
      .withProviderBatch(
        Effect.gen(function* () {
          yield* sink.write({
            events: [
              threadUpdatedEvent("batch-guard-overlap-child", thread, now, {
                worktreePath: child,
              }),
            ],
          });
          yield* sink.write({
            events: [
              threadUpdatedEvent("batch-guard-overlap-parent", thread, now, {
                worktreePath: root,
              }),
            ],
          });
          yield* Deferred.succeed(written, undefined);
          yield* Deferred.await(releaseBatch);
        }),
      )
      .pipe(Effect.timeoutOption("10 seconds"), Effect.forkScoped);
    const ready = yield* Deferred.await(written).pipe(Effect.timeoutOption("2 seconds"));
    assert.isTrue(Option.isSome(ready));

    const deletion = yield* withWorktreeDeletionGuard(
      [sibling],
      Deferred.succeed(deleted, "deleted").pipe(Effect.asVoid),
    ).pipe(Effect.forkScoped);
    const early = yield* Deferred.await(deleted).pipe(Effect.timeoutOption("200 millis"));
    assert.isTrue(Option.isNone(early));

    yield* Deferred.succeed(releaseBatch, undefined);
    const committed = yield* Fiber.join(batch);
    assert.isTrue(Option.isSome(committed));
    const finished = yield* Deferred.await(deleted).pipe(Effect.timeoutOption("2 seconds"));
    assert.isTrue(Option.isSome(finished));
    if (Option.isSome(finished)) assert.equal(finished.value, "deleted");
    yield* Fiber.join(deletion);
  }).pipe(Effect.provide(layerTest)),
);

it.live("protects a second unrelated path added to the same provider batch", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const firstPath = path.join(process.cwd(), ".provider-batch-guard-first");
    const secondPath = path.join(process.cwd(), ".provider-batch-guard-second");
    const thread = makeThread(ThreadId.make("thread:batch-guard-paths"), now, null);
    yield* sink.write({ events: [threadCreatedEvent("batch-guard-paths-created", thread, now)] });
    const written = yield* Deferred.make<void>();
    const releaseBatch = yield* Deferred.make<void>();
    const deleted = yield* Deferred.make<string>();

    const batch = yield* sink
      .withProviderBatch(
        Effect.gen(function* () {
          yield* sink.write({
            events: [
              threadUpdatedEvent("batch-guard-paths-first", thread, now, {
                worktreePath: firstPath,
              }),
            ],
          });
          yield* sink.write({
            events: [
              threadUpdatedEvent("batch-guard-paths-second", thread, now, {
                worktreePath: secondPath,
              }),
            ],
          });
          yield* Deferred.succeed(written, undefined);
          yield* Deferred.await(releaseBatch);
        }),
      )
      .pipe(Effect.timeoutOption("10 seconds"), Effect.forkScoped);
    const ready = yield* Deferred.await(written).pipe(Effect.timeoutOption("2 seconds"));
    assert.isTrue(Option.isSome(ready));

    const deletion = yield* withWorktreeDeletionGuard(
      [secondPath],
      Deferred.succeed(deleted, "deleted").pipe(Effect.asVoid),
    ).pipe(Effect.forkScoped);
    const early = yield* Deferred.await(deleted).pipe(Effect.timeoutOption("200 millis"));
    assert.isTrue(Option.isNone(early));

    yield* Deferred.succeed(releaseBatch, undefined);
    const committed = yield* Fiber.join(batch);
    assert.isTrue(Option.isSome(committed));
    const finished = yield* Deferred.await(deleted).pipe(Effect.timeoutOption("2 seconds"));
    assert.isTrue(Option.isSome(finished));
    if (Option.isSome(finished)) assert.equal(finished.value, "deleted");
    yield* Fiber.join(deletion);
  }).pipe(Effect.provide(layerTest)),
);

it.live("releases a provider batch binding guard when the batch fiber is interrupted", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const worktreePath = path.join(process.cwd(), ".provider-batch-guard-interrupted");
    const thread = makeThread(ThreadId.make("thread:batch-guard-interrupted"), now, null);
    yield* sink.write({
      events: [threadCreatedEvent("batch-guard-interrupted-created", thread, now)],
    });
    const written = yield* Deferred.make<void>();

    const batch = yield* sink
      .withProviderBatch(
        Effect.gen(function* () {
          yield* sink.write({
            events: [
              threadUpdatedEvent("batch-guard-interrupted-updated", thread, now, {
                worktreePath,
              }),
            ],
          });
          yield* Deferred.succeed(written, undefined);
          return yield* Effect.never;
        }),
      )
      .pipe(Effect.timeoutOption("10 seconds"), Effect.forkScoped);
    const ready = yield* Deferred.await(written).pipe(Effect.timeoutOption("2 seconds"));
    assert.isTrue(Option.isSome(ready));

    const interrupted = yield* Fiber.interrupt(batch).pipe(Effect.timeoutOption("2 seconds"));
    assert.isTrue(Option.isSome(interrupted));

    const deletion = yield* expectTimeout(
      withWorktreeDeletionGuard([worktreePath], Effect.succeed("deleted")),
    );
    assert.isTrue(Option.isSome(deletion));
    if (Option.isSome(deletion)) assert.equal(deletion.value, "deleted");
  }).pipe(Effect.provide(layerTest)),
);

it.live("interrupts a deletion wait cleanly and lets a later deletion proceed", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const worktreePath = path.join(process.cwd(), ".deletion-guard-interrupted-wait");
    const holding = yield* Deferred.make<void>();
    const releaseBinding = yield* Deferred.make<void>();
    const binding = yield* withWorktreeBindingGuard(
      [worktreePath],
      Effect.gen(function* () {
        yield* Deferred.succeed(holding, undefined);
        yield* Deferred.await(releaseBinding);
      }),
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(holding).pipe(Effect.timeoutOption("2 seconds"));

    const timedOut = yield* withWorktreeDeletionGuard(
      [worktreePath],
      Effect.succeed("deleted"),
    ).pipe(Effect.timeoutOption("100 millis"));
    assert.isTrue(Option.isNone(timedOut));

    yield* Deferred.succeed(releaseBinding, undefined);
    yield* Fiber.join(binding);
    const deletion = yield* expectTimeout(
      withWorktreeDeletionGuard([worktreePath], Effect.succeed("deleted")),
    );
    assert.isTrue(Option.isSome(deletion));
    if (Option.isSome(deletion)) assert.equal(deletion.value, "deleted");
  }).pipe(Effect.provide(layerTest)),
);
