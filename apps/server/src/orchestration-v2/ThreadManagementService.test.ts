import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2OmpControlInput,
  type OrchestrationV2Run,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  ProviderThreadId,
  ProviderDriverKind,
  ProviderSessionId,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { AgentScope } from "@t3tools/shared/AgentScope";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { traceSqlRouting } from "../persistence/testkit/SqliteRouting.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import {
  ThreadWorktreeRestore,
  WorktreeRecreateError,
} from "../workspace/restoreMissingWorktree.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { answeringRestartContinuation, restartContinuedRunIds } from "./RestartBackgroundNote.ts";

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    launchedFrom: { threadId: ThreadId.make("forged") },
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    reviewPullRequest: {
      host: "github.com",
      repository: "acme/app",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
    },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).not.toHaveProperty("reviewPullRequest");
  expect(stamped).not.toHaveProperty("linkOrigin");
  expect(stamped).not.toHaveProperty("delegatedFrom");
  expect(stamped).not.toHaveProperty("launchedFrom");
  const forged = { threadId: command.threadId };
  const base = { ...forged, commandId: command.commandId };
  const provenance = { createdBy: "user", creationSource: "web" } as const;
  const stop = ThreadManagementService.withCreationProvenance(
    { ...base, type: "thread.stop", stoppedBy: forged },
    provenance,
  );
  expect(stop).not.toHaveProperty("stoppedBy");
  const send = ThreadManagementService.withCreationProvenance(
    {
      ...base,
      ...provenance,
      type: "message.dispatch",
      messageId: MessageId.make("forged"),
      text: "hello",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      senderThreadId: command.threadId,
      notification: { source: { kind: "system" }, summary: "fake", outcome: "unknown" },
    },
    provenance,
  );
  expect(send).not.toHaveProperty("senderThreadId");
  expect(send).not.toHaveProperty("notification");
});

const layerReceiptsTest = CommandReceiptStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
);

const layerDispatchChokepointTest =
  (settingsLayer: ReturnType<typeof ServerSettings.layerTest>) => (dispatched: Array<string>) =>
    ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: ThreadId.make("thread:thread-management:chokepoint"),
                projectId: ProjectId.make("project:thread-management:chokepoint"),
                deletedAt: null,
                modelSelection: {
                  instanceId: ProviderInstanceId.make("codex_work"),
                  model: "test",
                },
              },
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.type);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(settingsLayer),
      Layer.provideMerge(layerReceiptsTest),
    );

it.effect(
  "the dispatch chokepoint refuses a continuation message.dispatch on a project-disabled instance before reaching the orchestrator",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const commandId = CommandId.make("command:thread-management:chokepoint-disabled");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const error = yield* Effect.flip(
        threads.dispatch({
          type: "message.dispatch",
          commandId,
          threadId,
          messageId: MessageId.make("message:thread-management:chokepoint-disabled"),
          text: "Background task completed.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );

      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect(dispatched).toEqual([]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect(
  "a replay of an already-accepted command id dispatches despite the instance now being disabled",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const commandId = CommandId.make("command:thread-management:chokepoint-replay");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      yield* receipts.insertIfAbsent({
        commandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });

      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId,
        threadId,
        messageId: MessageId.make("message:thread-management:chokepoint-replay"),
        text: "Background task completed.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });

      expect(dispatched).toEqual(["message.dispatch"]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect("dispatch rejects a message when its managed worktree cannot be recreated", () => {
  const threadId = ThreadId.make("missing-worktree");
  const instanceId = ProviderInstanceId.make("codex_work");
  const restore = Effect.fn("test.restore")(function* () {
    return yield* new WorktreeRecreateError({
      worktreePath: "/test/missing",
      branch: "feature",
      cause: "no base commit",
    });
  });
  const restoration = Layer.mock(ThreadWorktreeRestore)({
    restore,
  });
  const layer = ThreadManagementService.layerWithLegacyImporter.pipe(
    Layer.provide(
      Layer.mock(CommandOutputHub.CommandOutputHub)({ withLiveOutput: Effect.succeed }),
    ),
    Layer.provide(restoration),
    Layer.provide(
      Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
        pendingThreadCount: Effect.succeed(0),
        ensureTranscript: () => Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
      }),
    ),
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        recoveredQuestionPending: () => Effect.succeed(false),
        getThreadRecords: () =>
          Effect.succeed({
            thread: {
              id: threadId,
              projectId: ProjectId.make("test"),
              archivedAt: null,
              deletedAt: null,
              branch: "feature",
              worktreePath: "/test/missing",
              modelSelection: { instanceId, model: "test" },
            },
          } as OrchestrationV2ThreadProjection),
        dispatch: () => Effect.die("must reject before dispatch"),
      }),
    ),
    Layer.provide(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
      }),
    ),
    Layer.provideMerge(layerReceiptsTest),
  );
  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const commandId = CommandId.make("send-to-missing-worktree");
    const error = yield* Effect.flip(
      threads.dispatch({
        type: "message.dispatch",
        commandId,
        threadId,
        messageId: MessageId.make("message"),
        text: "Keep this draft",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      }),
    );
    expect(error).toMatchObject({
      _tag: "OrchestratorCommandRejectedError",
      cause: expect.objectContaining({
        message: expect.stringContaining("the message was not sent"),
      }),
    });
    expect(Option.isNone(yield* receipts.getByCommandId(commandId))).toBe(true);
  }).pipe(Effect.provide(layer));
});

it.effect.each([
  { label: "fails a send that starts a turn", running: false },
  { label: "still steers a running turn", running: true },
  { label: "fails a fresh send while a turn runs", running: true, extra: { freshContext: true } },
  {
    label: "fails an output-schema send while a turn runs",
    running: true,
    extra: { outputSchema: { type: "object" } },
  },
  { label: "sends a /compact without recreating it", running: false, text: "/compact" },
])(
  "sendToThread with a missing worktree that cannot be recreated $label",
  ({ running, extra, text }) => {
    const projectId = ProjectId.make("project:thread-management:worktree-gone");
    const threadId = ThreadId.make("thread:thread-management:worktree-gone");
    const dispatched: Array<string> = [];
    const layerTest = ThreadManagementService.layerWithLegacyImporter.pipe(
      Layer.provide(
        Layer.mock(CommandOutputHub.CommandOutputHub)({ withLiveOutput: Effect.succeed }),
      ),
      Layer.provide(
        Layer.succeed(ThreadWorktreeRestore, {
          markSetupPending: () => Effect.void,
          pendingSetup: () => Effect.undefined,
          setupDone: () => Effect.void,
          runSetupOnce: (_worktreePath, setup) => setup,
          restoreLeased: () => Effect.void,
          restore: () =>
            Effect.fail(
              new WorktreeRecreateError({
                worktreePath: "/worktrees/gone",
                branch: "t3/gone",
                cause: "no base commit",
              }),
            ),
        }),
      ),
      Layer.provide(
        Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
          ensureTranscript: () =>
            Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
        }),
      ),
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId,
                deletedAt: null,
                archivedAt: null,
                worktreePath: "/worktrees/gone",
                branch: "t3/gone",
                modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
              },
              runs: running
                ? [
                    {
                      id: RunId.make("run:thread-management:worktree-gone"),
                      status: "running",
                      activeAttemptId: "attempt:thread-management:worktree-gone",
                    },
                  ]
                : [],
              providerTurns: running
                ? [
                    {
                      runAttemptId: "attempt:thread-management:worktree-gone",
                      status: "running",
                    },
                  ]
                : [],
              messages: [],
              turnItems: [],
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.type);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provideMerge(layerReceiptsTest),
    );

    return Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const error = yield* Effect.flip(
        threads.sendToThread({
          projectId,
          threadId,
          commandId: CommandId.make("command:thread-management:worktree-gone"),
          messageId: MessageId.make("message:thread-management:worktree-gone"),
          text: text ?? "Reply with ok.",
          attachments: [],
          mode: "auto",
          ...extra,
          createdBy: "agent",
          creationSource: "mcp",
        }),
      );
      const steers = (running && extra === undefined) || text !== undefined;
      // The mock records no message, so a dispatched send ends in the projection read.
      expect(error._tag).toBe(
        steers ? "ThreadManagementDurableRunProjectionError" : "OrchestratorCommandRejectedError",
      );
      expect(dispatched).toEqual(steers ? ["message.dispatch"] : []);
    }).pipe(Effect.provide(layerTest));
  },
);

for (const type of ["thread.project.move", "thread.project.move-agent"] as const) {
  it.effect(`${type} refuses a provider disabled by the target project before dispatch`, () => {
    const projectId = ProjectId.make("project:disabled-move-target");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);
    return Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const common = {
        commandId: CommandId.make(`disabled:${type}`),
        threadId,
        projectId,
        expectedProjectId: ProjectId.make("project:thread-management:chokepoint"),
      };
      const error = yield* threads
        .dispatch(
          type === "thread.project.move"
            ? { ...common, type }
            : {
                ...common,
                type,
                runId: RunId.make("run:active"),
                providerSessionId: ProviderSessionId.make("session:active"),
                continuationPrompt: "Continue here.",
              },
        )
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect(dispatched).toEqual([]);
    }).pipe(Effect.provide(layerTest));
  });
}

const restartWaitFixture = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const projectId = ProjectId.make("project:thread-management:wait-restart");
  const threadId = ThreadId.make("thread:thread-management:wait-restart");
  const runId = RunId.make("run:thread-management:wait-restart");
  const continuationId = RunId.make("run:thread-management:wait-restart:2");
  const lastRunId = RunId.make("run:thread-management:wait-restart:3");
  const providerInstanceId = ProviderInstanceId.make("codex");
  const modelSelection = { instanceId: providerInstanceId, model: "gpt-5" };
  const now = yield* DateTime.now;
  yield* store.apply({
    type: "thread.created",
    id: EventId.make("event:wait-restart:thread"),
    threadId,
    occurredAt: now,
    payload: {
      id: threadId,
      projectId,
      title: "Restart wait",
      providerInstanceId,
      modelSelection,
      createdBy: "user",
      creationSource: "web",
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  const putRun = (
    run: Pick<
      OrchestrationV2Run,
      | "id"
      | "ordinal"
      | "status"
      | "restartContinuationOfRunId"
      | "outputSchema"
      | "output"
      | "restartCancelledBackgroundWork"
    >,
    type: "run.created" | "run.updated" = "run.created",
  ) =>
    store.apply({
      type,
      id: EventId.make(`event:wait-restart:${run.id}:${run.status}`),
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: {
        ...run,
        threadId,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make(`message:${run.id}`),
        rootNodeId: NodeId.make(`node:${run.id}`),
        activeAttemptId: null,
        requestedAt: now,
        startedAt: now,
        completedAt: run.status === "running" ? null : now,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
  yield* putRun({ id: runId, ordinal: 1, status: "cancelled" });
  const historySize = 10;
  yield* sql`
      WITH RECURSIVE history(ordinal) AS (
        SELECT 2 UNION ALL SELECT ordinal + 1 FROM history WHERE ordinal < ${historySize}
      )
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, provider_instance_id, provider_thread_id,
        status, requested_at, completed_at, payload_json
      )
      SELECT 'run:wait-history:' || history.ordinal, thread_id, history.ordinal, provider,
        provider_instance_id, provider_thread_id, 'completed', requested_at, completed_at,
        json_set(payload_json, '$.id', 'run:wait-history:' || history.ordinal,
          '$.ordinal', history.ordinal, '$.status', 'completed')
      FROM history CROSS JOIN orchestration_v2_projection_runs WHERE run_id = ${runId}
    `;
  const subscribed = yield* Deferred.make<void>();
  const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
  const reads = yield* Queue.unbounded<number>();
  let pending = true;
  const stored = (sequence: number, event: object) =>
    ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        recoveredQuestionPending: () => Effect.succeed(false),
        getThreadEventSequence: () => Effect.succeed(0),
        restartContinuationPending: (run) => Effect.succeed(pending && run.id === runId),
        awaitRestartContinuation: () => Effect.never,
        streamStoredEventsFrom: (input) =>
          input?.eventType === "run.updated"
            ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                Stream.drain,
                Stream.concat(Stream.fromQueue(events)),
              )
            : Stream.never,
        getThreadRecords: (id, fields, filter) =>
          store.getThreadRecords(id, fields, filter).pipe(
            Effect.mapError(
              (cause) => new Orchestrator.OrchestratorProjectionError({ threadId: id, cause }),
            ),
            Effect.tap((records) =>
              "runs" in records && Array.isArray(records.runs)
                ? Queue.offer(reads, records.runs.length)
                : Effect.void,
            ),
          ),
      }),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(layerReceiptsTest),
  );
  const service = yield* ThreadManagementService.ThreadManagementService.pipe(
    Effect.provide(layerTest),
  );
  return {
    service,
    threadId,
    projectId,
    runId,
    continuationId,
    lastRunId,
    historySize,
    sql,
    subscribed,
    events,
    reads,
    stored,
    putRun,
    now,
    resumed: () => {
      pending = false;
    },
  };
});

it.effect("steerQueuedRun ignores completed turns and reads no finished runs", () =>
  Effect.gen(function* () {
    const { service, threadId, reads, sql } = yield* restartWaitFixture;
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns
      (provider_turn_id, provider_thread_id, thread_id, node_id, ordinal, status, payload_json)
      VALUES ('provider-turn:old', 'provider-thread:old', ${threadId}, 'node:old', 0, 'completed', '{}')`;
    const promoted = yield* service.steerQueuedRun({
      threadId,
      commandId: CommandId.make("command:steer-idle"),
      queuedRunId: RunId.make("run:queued"),
    });
    expect(promoted).toBe(false);
    expect(yield* Queue.take(reads)).toBe(0);
  }).pipe(
    Effect.provide(
      ProjectionStore.layer.pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);

it.effect("waitForThread follows a restart continuation instead of the cut run", () =>
  Effect.gen(function* () {
    const {
      service,
      threadId,
      projectId,
      runId,
      continuationId,
      lastRunId,
      historySize,
      sql,
      subscribed,
      events,
      reads,
      stored,
      putRun,
      resumed,
    } = yield* restartWaitFixture;
    const { queries, trace } = traceSqlRouting();
    const fiber = yield* trace(
      service.waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 }),
    ).pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    const initialRows = yield* Queue.take(reads);
    const continuation = {
      id: continuationId,
      ordinal: historySize + 1,
      restartContinuationOfRunId: runId,
      status: "running",
    } as const;
    yield* putRun(continuation);
    yield* putRun({
      ...continuation,
      id: RunId.make("run:wait-restart:later-branch"),
      ordinal: historySize + 2,
      status: "failed",
    });
    resumed();
    yield* Queue.offer(events, stored(1, { type: "run.updated", payload: continuation }));
    const continuationRows = yield* Queue.take(reads);
    yield* putRun({ ...continuation, status: "cancelled" }, "run.updated");
    const lastRun = {
      id: lastRunId,
      ordinal: historySize + 3,
      restartContinuationOfRunId: continuationId,
      status: "completed",
    } as const;
    yield* putRun(lastRun);
    yield* Queue.offer(events, stored(2, { type: "run.updated", payload: lastRun }));
    const result = yield* Fiber.join(fiber);
    const lastRows = yield* Queue.take(reads);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: lastRunId, status: "completed" },
    });
    expect([initialRows, continuationRows, lastRows]).toEqual([1, 2, 3]);
    const statement = queries.find(({ query }) =>
      query.includes("orchestration_v2_projection_runs"),
    );
    expect(statement).toBeDefined();
    const plan = yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${statement!.query}`, [
      threadId,
      threadId,
      JSON.stringify([runId]),
      threadId,
    ]);
    const planDetails = plan.map(({ detail }) => detail).join("\n");
    expect(planDetails).toMatch(
      /SEARCH orchestration_v2_projection_runs USING INDEX \w+ \(run_id=\?\)/,
    );
    expect(planDetails).toMatch(
      /SEARCH continuation USING INDEX orchestration_v2_projection_runs_restart_continuation_idx \(thread_id=\? AND <expr>=\?\)/,
    );
  }).pipe(
    Effect.provide(
      ProjectionStore.layer.pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);

it.effect(
  "waitForThread without runId skips a queued run cancelled while an earlier run is active",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:wait-cancelled-queued");
      const threadId = ThreadId.make("thread:thread-management:wait-cancelled-queued");
      const activeRunId = RunId.make("run:thread-management:wait-cancelled-queued:1");
      const cancelledRunId = RunId.make("run:thread-management:wait-cancelled-queued:2");
      let subscribed = yield* Deferred.make<void>();
      const cancellationRead = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
      let runs = [
        {
          id: activeRunId,
          ordinal: 1,
          status: "running" as OrchestrationV2Run["status"],
          startedAt: at(0),
          completedAt: null as DateTime.Utc | null,
        },
        {
          id: cancelledRunId,
          ordinal: 2,
          status: "queued" as OrchestrationV2Run["status"],
          startedAt: null,
          completedAt: null as DateTime.Utc | null,
        },
      ];
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            recoveredQuestionPending: () => Effect.succeed(false),
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: () => Effect.succeed(false),
            awaitRestartContinuation: () => Effect.never,
            streamStoredEventsFrom: (input) =>
              input?.eventType === "run.updated"
                ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.fromQueue(events)),
                  )
                : Stream.never,
            getThreadRecords: () =>
              Effect.gen(function* () {
                const snapshot = runs;
                if (snapshot[1]?.status === "cancelled" && snapshot[0]?.status === "running") {
                  yield* Deferred.succeed(cancellationRead, undefined);
                }
                return {
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: snapshot,
                } as unknown as OrchestrationV2ThreadProjection;
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );

      const whileQueued = yield* service
        .waitForThread({ projectId, threadId, timeoutMs: 60 * 60 * 1_000 })
        .pipe(Effect.forkChild);
      yield* Deferred.await(subscribed);
      runs = [runs[0]!, { ...runs[1]!, status: "cancelled", completedAt: at(1) }];
      yield* Queue.offer(events, {
        sequence: 1,
        event: { type: "run.updated", threadId, payload: runs[1] },
      } as unknown as OrchestrationV2StoredEvent);
      yield* Deferred.await(cancellationRead);
      runs = [{ ...runs[0]!, status: "completed", completedAt: at(2) }, runs[1]!];
      yield* Queue.offer(events, {
        sequence: 2,
        event: { type: "run.updated", threadId, payload: runs[0] },
      } as unknown as OrchestrationV2StoredEvent);
      expect(yield* Fiber.join(whileQueued)).toMatchObject({
        timedOut: false,
        run: { id: activeRunId, status: "completed" },
      });

      subscribed = yield* Deferred.make<void>();
      runs = [{ ...runs[0]!, status: "running", completedAt: null }, runs[1]!];
      const afterCancel = yield* service
        .waitForThread({ projectId, threadId, timeoutMs: 60 * 60 * 1_000 })
        .pipe(Effect.forkChild);
      yield* Effect.race(Deferred.await(subscribed), Fiber.await(afterCancel));
      expect(yield* Deferred.isDone(subscribed)).toBe(true);
      runs = [{ ...runs[0]!, status: "completed", completedAt: at(2) }, runs[1]!];
      yield* Queue.offer(events, {
        sequence: 3,
        event: { type: "run.updated", threadId, payload: runs[0] },
      } as unknown as OrchestrationV2StoredEvent);
      expect(yield* Fiber.join(afterCancel)).toMatchObject({
        timedOut: false,
        run: { id: activeRunId, status: "completed" },
      });

      const afterCompleted = yield* service.waitForThread({
        projectId,
        threadId,
        timeoutMs: 60 * 60 * 1_000,
      });
      expect(afterCompleted).toMatchObject({
        timedOut: false,
        run: { id: activeRunId, status: "completed" },
      });
    }),
);

it.effect("waitForThread can wait past an ended run for the thread's delegated work", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-delegated");
    const threadId = ThreadId.make("thread:thread-management:wait-delegated");
    const runId = RunId.make("run:thread-management:wait-delegated");
    const wakeRunId = RunId.make("run:thread-management:wait-delegated:wake");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
    const run = (id: RunId, ordinal: number, status: OrchestrationV2Run["status"], end: number) =>
      ({
        id,
        ordinal,
        status,
        startedAt: at(end - 1),
        completedAt: status === "running" ? null : at(end),
      }) as unknown as OrchestrationV2Run;
    // The run ended, but a task it delegated still runs and will wake the thread.
    let runs = [run(runId, 1, "completed", 1)];
    let subagents = [{ status: "running" }];
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "subagent.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs,
                  messages: [],
                  subagents,
                  providerThreads: [],
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    // Without the option, the ended run is the answer, as before.
    expect(
      yield* service.waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 }),
    ).toMatchObject({ timedOut: false, run: { id: runId } });
    expect(
      yield* service.waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 }),
    ).not.toHaveProperty("resultRun");

    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 60 * 60 * 1_000,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.forkChild);
    // A wait that returns early fails below instead of hanging here.
    yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
    // The task finishes; its delivery wakes the thread, whose next run answers.
    subagents = [{ status: "completed" }];
    runs = [...runs, run(wakeRunId, 2, "completed", 3)];
    yield* Queue.offer(events, stored(1, { type: "subagent.updated", payload: {} }));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "completed" },
      resultRun: { id: wakeRunId, status: "completed" },
    });
  }),
);

it.effect("a run's delegated work does not include a message queued behind it", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-queued");
    const threadId = ThreadId.make("thread:thread-management:wait-queued");
    const runId = RunId.make("run:thread-management:wait-queued");
    const queuedRunId = RunId.make("run:thread-management:wait-queued:queued");
    const wakeRunId = RunId.make("run:thread-management:wait-queued:wake");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
    const run = (id: RunId, ordinal: number, status: OrchestrationV2Run["status"], end: number) =>
      ({
        id,
        ordinal,
        status,
        startedAt: status === "queued" ? null : at(end - 1),
        completedAt: status === "completed" ? at(end) : null,
      }) as unknown as OrchestrationV2Run;
    // The run ended; another message was sent to the thread and waits behind it.
    let runs = [run(runId, 1, "completed", 1), run(queuedRunId, 2, "queued", 0)];
    let messages: Array<object> = [
      {
        id: MessageId.make("message:thread-management:wait-queued"),
        runId: queuedRunId,
        role: "user",
        createdBy: "agent",
      },
    ];
    let subagents: Array<object> = [];
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "subagent.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: (_threadId, _fields, filter) =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs,
                  // Only a read of the runs' own messages sees the send; the other reads monitor notices.
                  messages: filter?.messageRunIds === undefined ? [] : messages,
                  turnItems: [],
                  subagents,
                  providerThreads: [],
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const wait = {
      projectId,
      threadId,
      runId,
      timeoutMs: 60 * 60 * 1_000,
      untilDelegatedWorkSettled: true,
    };
    expect(yield* service.waitForThread(wait)).toMatchObject({
      timedOut: false,
      resultRun: { id: runId, status: "completed" },
    });

    // A task the run delegated still holds it, and its wake answers, ahead of the queued send.
    subagents = [{ runId, status: "running" }];
    const fiber = yield* service.waitForThread(wait).pipe(Effect.forkChild);
    yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
    subagents = [{ runId, status: "completed" }];
    runs = [...runs, run(wakeRunId, 3, "completed", 3)];
    messages = [
      ...messages,
      {
        id: MessageId.make("message:thread-management:wait-queued:wake"),
        runId: wakeRunId,
        role: "user",
        delegatedCompletion: {},
      },
    ];
    yield* Queue.offer(events, stored(1, { type: "subagent.updated", payload: {} }));
    expect(yield* Fiber.join(fiber)).toMatchObject({
      timedOut: false,
      resultRun: { id: wakeRunId, status: "completed" },
    });
  }),
);

it.effect("a run's delegated work excludes an earlier run's tasks, not a later run's restart", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-earlier");
    const threadId = ThreadId.make("thread:thread-management:wait-earlier");
    const earlierRunId = RunId.make("run:thread-management:wait-earlier:earlier");
    const runId = RunId.make("run:thread-management:wait-earlier");
    const monitorRunId = RunId.make("run:thread-management:wait-earlier:monitor");
    const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
    const run = (id: RunId, ordinal: number) =>
      ({
        id,
        ordinal,
        status: "completed",
        startedAt: at(ordinal - 1),
        completedAt: at(ordinal),
      }) as unknown as OrchestrationV2Run;
    const monitorNotice = {
      id: MessageId.make("message:thread-management:wait-earlier:monitor"),
      runId: monitorRunId,
      role: "user",
      notification: { source: { kind: "monitor" }, outcome: "updated" },
    };
    // The earlier run's task is still running; a monitor update after the run lost its process.
    let monitorContinuationPending = true;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: (pendingRun) =>
            Effect.sync(() => pendingRun.id === monitorRunId && monitorContinuationPending),
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [run(earlierRunId, 1), run(runId, 2), run(monitorRunId, 3)],
              messages: [monitorNotice],
              subagents: [{ runId: earlierRunId, status: "running" }],
              providerThreads: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const wait = {
      projectId,
      threadId,
      runId,
      timeoutMs: 1_000,
      untilDelegatedWorkSettled: true,
    };

    const held = yield* service.waitForThread(wait).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    expect((yield* Fiber.join(held)).timedOut).toBe(true);

    monitorContinuationPending = false;
    const settled = yield* service.waitForThread(wait).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    expect(yield* Fiber.join(settled)).toMatchObject({
      timedOut: false,
      resultRun: { id: runId },
    });
  }),
);

it.effect("a run's delegated work follows its task results into later runs, not a send's", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-attributed");
    const threadId = ThreadId.make("thread:thread-management:wait-attributed");
    const runId = RunId.make("run:thread-management:wait-attributed");
    const sendRunId = RunId.make("run:thread-management:wait-attributed:send");
    const sendWakeRunId = RunId.make("run:thread-management:wait-attributed:send-wake");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
    const run = (id: RunId, ordinal: number, status: OrchestrationV2Run["status"], end: number) =>
      ({
        id,
        ordinal,
        status,
        startedAt: at(end - 1),
        completedAt: status === "completed" ? at(end) : null,
      }) as unknown as OrchestrationV2Run;
    const send = (id: RunId) => ({
      id: MessageId.make("message:thread-management:wait-attributed:send"),
      runId: id,
      role: "user",
      createdBy: "agent",
    });
    const wake = (id: RunId, parentRunId: RunId) => ({
      id: MessageId.make("message:thread-management:wait-attributed:wake"),
      runId: id,
      role: "user",
      delegatedCompletion: { parentRunId, generation: 1, taskIds: [] },
    });
    // A send started after the run delegated a task of its own, whose result was later
    // steered into the send's run.
    let runs = [run(runId, 1, "completed", 1), run(sendRunId, 2, "running", 2)];
    let messages: Array<object> = [send(sendRunId), wake(sendRunId, runId)];
    let subagents: Array<object> = [{ runId, status: "completed" }];
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "subagent.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: (_threadId, _fields, filter) =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs,
                  messages: filter?.messageRunIds === undefined ? [] : messages,
                  turnItems: [],
                  subagents,
                  providerThreads: [],
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const wait = {
      projectId,
      threadId,
      runId,
      timeoutMs: 60 * 60 * 1_000,
      untilDelegatedWorkSettled: true,
    };
    // The send's run received the run's result, so it answers for the run.
    const fiber = yield* service.waitForThread(wait).pipe(Effect.forkChild);
    yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
    runs = [run(runId, 1, "completed", 1), run(sendRunId, 2, "completed", 3)];
    yield* Queue.offer(events, stored(1, { type: "subagent.updated", payload: {} }));
    expect(yield* Fiber.join(fiber)).toMatchObject({
      timedOut: false,
      resultRun: { id: sendRunId, status: "completed" },
    });

    // A task the send delegated, and the wake its result starts, are the send's work.
    runs = [
      run(runId, 1, "completed", 1),
      run(sendRunId, 2, "completed", 2),
      run(sendWakeRunId, 3, "running", 3),
    ];
    messages = [send(sendRunId), wake(sendWakeRunId, sendRunId)];
    subagents = [{ runId: sendRunId, status: "completed" }];
    expect(yield* service.waitForThread(wait)).toMatchObject({
      timedOut: false,
      resultRun: { id: runId, status: "completed" },
    });
  }),
);

it.effect(
  "waitForThread untilOutput returns the result a restart's rerun submitted after a later message",
  () =>
    Effect.gen(function* () {
      const {
        service: threads,
        threadId,
        projectId,
        runId,
        putRun,
        resumed,
        now,
        events,
        stored,
        historySize,
      } = yield* restartWaitFixture;
      resumed();
      const outputSchema = { required: ["built"] };
      yield* putRun({ id: runId, ordinal: 1, status: "completed", outputSchema }, "run.updated");
      const later = RunId.make("later");
      yield* putRun({
        id: later,
        ordinal: historySize + 1,
        status: "completed",
        restartCancelledBackgroundWork: [{ kind: "shell", label: "build", awaited: true, runId }],
      });
      const continuation = {
        id: RunId.make("continuation"),
        ordinal: historySize + 2,
        restartContinuationOfRunId: later,
        outputSchema,
        status: "running",
      } as const;
      yield* putRun(continuation);

      const startWait = threads
        .waitForThread({
          threadId,
          projectId,
          runId,
          untilOutput: true,
          timeoutMs: 1000,
        })
        .pipe(Effect.forkChild);
      // A workflow step reads an unfinished rerun as a stopped turn, so a timeout names the asked run.
      const early = yield* startWait;
      yield* TestClock.adjust(1000);
      expect(yield* Fiber.join(early)).toMatchObject({ timedOut: true, run: { id: runId } });

      const waiter = yield* startWait;
      yield* TestClock.adjust(0);
      const done = {
        ...continuation,
        status: "completed",
        output: { value: { built: true }, submittedAt: DateTime.formatIso(now) },
      } as const;
      yield* putRun(done, "run.updated");
      yield* Queue.offer(events, stored(1, { type: "run.updated", payload: done }));
      yield* TestClock.adjust(1000);
      const waited = yield* Fiber.join(waiter);
      expect({ timedOut: waited.timedOut, output: waited.run?.output?.value }).toEqual({
        timedOut: false,
        output: { built: true },
      });
    }).pipe(
      Effect.provide(
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provideMerge(SqlitePersistence.layerMemory),
        ),
      ),
    ),
);

it.effect(
  "a turn that ended without its result is waited past, and a later turn answers for it",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:owed");
      const threadId = ThreadId.make("thread:thread-management:owed");
      const runId = RunId.make("run:thread-management:owed");
      const wakeRunId = RunId.make("run:thread-management:owed:wake");
      const subscribed = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      const outputSchema = { type: "object", required: ["head"] };
      const run = (id: RunId, ordinal: number, fields: object) =>
        ({ id, ordinal, ...fields }) as unknown as OrchestrationV2Run;
      // The agent ended its turn to wait for something, without the result it was asked for.
      let runs = [run(runId, 1, { status: "completed", outputSchema })];
      const submitted: Array<unknown> = [];
      const stored = (sequence: number, event: object) =>
        ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            recoveredQuestionPending: () => Effect.succeed(false),
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: () => Effect.succeed(false),
            streamStoredEventsFrom: (input) =>
              input?.eventType === "run.output-submitted"
                ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.fromQueue(events)),
                  )
                : Stream.never,
            getThreadRecords: () =>
              Effect.sync(
                () =>
                  ({
                    thread: { id: threadId, projectId, deletedAt: null },
                    runs,
                  }) as unknown as OrchestrationV2ThreadProjection,
              ),
            dispatch: (command) =>
              Effect.sync(() => {
                submitted.push(command);
                return { sequence: 1 } as never;
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const wait = { projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 };
      // Without the option the ended turn is the answer, as before.
      expect(yield* service.waitForThread(wait)).toMatchObject({ timedOut: false });
      // A turn asked for nothing owes nothing, so the option does not hold it.
      const plainRunId = RunId.make("run:thread-management:owed:plain");
      runs = [run(plainRunId, 0, { status: "completed" }), ...runs];
      expect(
        yield* Effect.raceFirst(
          service.waitForThread({ ...wait, runId: plainRunId, untilOutput: true }),
          Effect.as(Deferred.await(subscribed), "waited for a result"),
        ),
      ).toMatchObject({ timedOut: false, run: { id: plainRunId } });
      runs = runs.slice(1);

      const fiber = yield* service
        .waitForThread({ ...wait, untilOutput: true })
        .pipe(Effect.forkChild);
      yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
      // Something wakes the thread. The turn it starts was asked for nothing, and submits anyway.
      // A request queued behind it asks for a result of its own, and is not the one owed.
      const queuedRunId = RunId.make("run:thread-management:owed:queued");
      runs = [
        ...runs,
        run(wakeRunId, 2, { status: "running" }),
        run(queuedRunId, 3, { status: "queued", outputSchema }),
      ];
      const accepted = yield* service.submitRunOutput({
        threadId,
        commandId: CommandId.make("command:thread-management:owed"),
        json: '{"head":"abc"}',
      });
      expect(accepted.runId).toBe(runId);
      expect(submitted).toMatchObject([
        { type: "run.output.submit", runId, value: { head: "abc" } },
      ]);
      const output = { value: { head: "abc" }, submittedAt: "2026-01-01T00:00:00.000Z" };
      runs = [run(runId, 1, { status: "completed", outputSchema, output }), runs[1]!, runs[2]!];
      yield* Queue.offer(events, stored(1, { type: "run.output-submitted", payload: {} }));
      expect(yield* Fiber.join(fiber)).toMatchObject({
        timedOut: false,
        run: { id: runId, output },
      });

      // The result is given once: a later plain turn has nothing to submit to.
      const again = yield* service
        .submitRunOutput({
          threadId,
          commandId: CommandId.make("command:thread-management:owed:again"),
          json: '{"head":"def"}',
        })
        .pipe(Effect.flip);
      expect(again.message).toContain("not asked for a result");
    }),
);

it.effect("waitForThread settles delegated work on a thread rolled back past its only run", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-rolled-back");
    const threadId = ThreadId.make("thread:thread-management:wait-rolled-back");
    const runId = RunId.make("run:thread-management:wait-rolled-back");
    const rolledBack = {
      id: runId,
      ordinal: 1,
      status: "rolled_back",
      startedAt: DateTime.makeUnsafe(0),
      completedAt: DateTime.makeUnsafe(1_000),
    } as unknown as OrchestrationV2Run;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [rolledBack],
              messages: [],
              subagents: [],
              providerThreads: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 60_000,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.forkChild);
    // Nothing will ever run there again, so a wait still open runs out here.
    yield* TestClock.adjust(Duration.millis(60_000));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "rolled_back" },
      resultRun: { id: runId, status: "rolled_back" },
    });
  }),
);

it.effect("waitForThread waits for output only from a run that was asked for one", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-output");
    const threadId = ThreadId.make("thread:thread-management:wait-output");
    const askedRunId = RunId.make("run:thread-management:wait-output:asked");
    const plainRunId = RunId.make("run:thread-management:wait-output:plain");
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [
                { id: askedRunId, status: "completed", outputSchema: { type: "object" } },
                { id: plainRunId, status: "completed" },
              ],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const wait = (runId: RunId) =>
      service
        .waitForThread({ projectId, threadId, runId, timeoutMs: 60_000, untilOutput: true })
        .pipe(Effect.forkChild);
    const asked = yield* wait(askedRunId);
    const plain = yield* wait(plainRunId);
    yield* TestClock.adjust(Duration.millis(60_000));

    // A later turn may still submit the result the first run owes.
    expect(yield* Fiber.join(asked)).toMatchObject({ timedOut: true, run: { id: askedRunId } });
    // Nothing can submit one for a run that never asked, so its end is the answer.
    expect(yield* Fiber.join(plain)).toMatchObject({
      timedOut: false,
      run: { id: plainRunId, status: "completed" },
    });
  }),
);

it.effect("interruptThread reports a named run that finishes before the interrupt commits", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:interrupt-race");
    const threadId = ThreadId.make("thread:interrupt-race");
    const runId = RunId.make("run:interrupt-race");
    let reads = 0;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadRecords: () => {
            reads += 1;
            return Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [
                {
                  id: runId,
                  ordinal: 1,
                  status: reads === 1 ? "running" : "completed",
                },
              ],
              providerTurns: [],
            } as unknown as OrchestrationV2ThreadProjection);
          },
          dispatch: () =>
            Effect.fail(
              new Orchestrator.OrchestratorDispatchError({
                commandId: CommandId.make("interrupt"),
                commandType: "run.interrupt",
              }),
            ),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const result = yield* service.interruptThread({
      projectId,
      threadId,
      commandId: CommandId.make("interrupt"),
      runId,
    });
    expect(result).toMatchObject({
      type: "already_terminal",
      run: { id: runId, status: "completed" },
    });
  }),
);

it.effect("waitForThread returns the cut run once its continuation is declined", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-declined");
    const threadId = ThreadId.make("thread:thread-management:wait-declined");
    const runId = RunId.make("run:thread-management:wait-declined");
    const subscribed = yield* Deferred.make<void>();
    const declined = yield* Deferred.make<void>();
    let pending = true;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(pending),
          awaitRestartContinuation: () => Deferred.await(declined),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "run.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.never),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [
                {
                  id: runId,
                  status: "cancelled",
                  userMessageId: MessageId.make("message:wait-declined"),
                },
              ],
              messages: [{ id: MessageId.make("message:wait-declined"), runId }],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    pending = false;
    yield* Deferred.succeed(declined, undefined);
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({ timedOut: false, run: { id: runId, status: "cancelled" } });
  }),
);

// regression: #62553 remote follow-ups wait for their own retry after Send now requeues them
it.effect(
  "waitForThread follows a promoted message back to the queue when steering is declined",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:wait-promoted");
      const threadId = ThreadId.make("thread:thread-management:wait-promoted");
      const activeId = RunId.make("run:thread-management:wait-promoted:active");
      const originalId = RunId.make("run:thread-management:wait-promoted:original");
      const retryId = RunId.make("run:thread-management:wait-promoted:retry");
      const messageId = MessageId.make("message:thread-management:wait-promoted");
      const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
      const makeRun = (input: {
        readonly id: RunId;
        readonly ordinal: number;
        readonly status: OrchestrationV2Run["status"];
        readonly userMessageId: MessageId;
        readonly startedAt: DateTime.Utc | null;
        readonly completedAt: DateTime.Utc | null;
      }) => ({ ...input }) as unknown as OrchestrationV2Run;
      let runs = [
        makeRun({
          id: activeId,
          ordinal: 1,
          status: "running",
          userMessageId: MessageId.make("message:thread-management:wait-promoted:active"),
          startedAt: at(0),
          completedAt: null,
        }),
        makeRun({
          id: originalId,
          ordinal: 2,
          status: "cancelled",
          userMessageId: messageId,
          startedAt: null,
          completedAt: at(0),
        }),
      ];
      let messages = [
        {
          id: messageId,
          runId: activeId,
          role: "user" as const,
          createdBy: "user" as const,
          creationSource: "web" as const,
          text: "Promoted queued message",
          streaming: false,
          attachments: [],
          createdAt: at(0),
          updatedAt: at(0),
        },
      ];
      const runEvents = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      const initialRead = yield* Deferred.make<void>();
      const sawRequeuedRead = yield* Deferred.make<void>();
      const stored = (sequence: number, payload: OrchestrationV2Run) =>
        ({
          sequence,
          event: { threadId, type: "run.updated", payload },
        }) as unknown as OrchestrationV2StoredEvent;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            recoveredQuestionPending: () => Effect.succeed(false),
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: () => Effect.succeed(false),
            delegatedTaskResultPending: () => Effect.succeed(false),
            streamStoredEventsFrom: (input) =>
              input?.eventType === "run.updated" ? Stream.fromQueue(runEvents) : Stream.never,
            hasUnreadSteer: () => Effect.succeed(false),
            getThreadRecords: (_id, fields, filter) =>
              Effect.gen(function* () {
                const requestedRunIds = filter?.runIds;
                const requestedMessageIds = filter?.messageIds;
                const requestedMessageRunIds = filter?.messageRunIds;
                if (
                  (fields as ReadonlyArray<string>).includes("messages") &&
                  requestedMessageIds?.includes(messageId)
                ) {
                  if (messages[0]?.runId === activeId)
                    yield* Deferred.succeed(initialRead, undefined);
                  if (messages[0]?.runId === retryId)
                    yield* Deferred.succeed(sawRequeuedRead, undefined);
                }
                return {
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: (fields as ReadonlyArray<string>).includes("runs")
                    ? requestedRunIds === undefined
                      ? runs
                      : runs.filter((candidate) => requestedRunIds.includes(candidate.id))
                    : [],
                  messages: (fields as ReadonlyArray<string>).includes("messages")
                    ? messages.filter(
                        (candidate) =>
                          (requestedMessageIds === undefined ||
                            requestedMessageIds.includes(candidate.id)) &&
                          (requestedMessageRunIds === undefined ||
                            requestedMessageRunIds.includes(candidate.runId)),
                      )
                    : [],
                  subagents: [],
                  providerThreads: [],
                } as unknown as OrchestrationV2ThreadProjection;
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const waiter = yield* service
        .waitForThread({
          projectId,
          threadId,
          runId: originalId,
          untilDelegatedWorkSettled: true,
          timeoutMs: 15_000,
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(initialRead);

      const activeDone = makeRun({
        id: activeId,
        ordinal: 1,
        status: "completed",
        userMessageId: MessageId.make("message:thread-management:wait-promoted:active"),
        startedAt: at(0),
        completedAt: at(1),
      });
      // Send now requeued the promoted message to its own queued retry.
      runs = [
        activeDone,
        runs[1]!,
        makeRun({
          id: retryId,
          ordinal: 3,
          status: "queued",
          userMessageId: messageId,
          startedAt: null,
          completedAt: null,
        }),
      ];
      messages = [{ ...messages[0]!, runId: retryId }];
      yield* Queue.offer(runEvents, stored(1, activeDone));
      const progressed = yield* Effect.raceFirst(
        Deferred.await(sawRequeuedRead).pipe(Effect.as("read" as const)),
        Fiber.await(waiter).pipe(Effect.as("settled" as const)),
      );
      expect(progressed).toBe("read");
      for (let tick = 0; tick < 5; tick++) yield* Effect.yieldNow;
      expect(waiter.pollUnsafe()).toBeUndefined();

      const retryDone = makeRun({
        id: retryId,
        ordinal: 3,
        status: "completed",
        userMessageId: messageId,
        startedAt: at(2),
        completedAt: at(2),
      });
      runs = [runs[0]!, runs[1]!, retryDone];
      yield* Queue.offer(runEvents, stored(2, retryDone));
      const waited = yield* Fiber.join(waiter);
      expect(waited.run?.id).toBe(retryId);
      expect(waited.resultRun?.id).toBe(retryId);
    }),
);

// regression: #62553 Stop discards an unread steer and releases the remote follow-up wait
it.effect("waitForThread settles once Stop discards the promoted message's unread steer", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-unread-steer");
    const threadId = ThreadId.make("thread:thread-management:wait-unread-steer");
    const activeId = RunId.make("run:thread-management:wait-unread-steer:active");
    const originalId = RunId.make("run:thread-management:wait-unread-steer:original");
    const messageId = MessageId.make("message:thread-management:wait-unread-steer");
    const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
    const makeRun = (input: {
      readonly id: RunId;
      readonly ordinal: number;
      readonly status: OrchestrationV2Run["status"];
      readonly userMessageId: MessageId;
      readonly startedAt: DateTime.Utc | null;
      readonly completedAt: DateTime.Utc | null;
    }) => ({ ...input }) as unknown as OrchestrationV2Run;
    let runs = [
      makeRun({
        id: activeId,
        ordinal: 1,
        status: "running",
        userMessageId: MessageId.make("message:thread-management:wait-unread-steer:active"),
        startedAt: at(0),
        completedAt: null,
      }),
      makeRun({
        id: originalId,
        ordinal: 2,
        status: "cancelled",
        userMessageId: messageId,
        startedAt: null,
        completedAt: at(0),
      }),
    ];
    const messages = [
      {
        id: messageId,
        runId: activeId,
        role: "user" as const,
        createdBy: "user" as const,
        creationSource: "web" as const,
        text: "Promoted queued message",
        streaming: false,
        attachments: [],
        createdAt: at(0),
        updatedAt: at(0),
      },
    ];
    let steer = {
      id: "turn-item:wait-unread-steer",
      type: "user_message" as const,
      threadId,
      runId: activeId,
      messageId,
      inputIntent: "promoted_queued_to_steer",
      status: "pending" as "pending" | "cancelled",
      completedAt: null as DateTime.Utc | null,
    };
    let turnItems: Array<unknown> = [steer];
    const runEvents = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const turnItemEvents = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const initialRead = yield* Deferred.make<void>();
    const sawUnread = yield* Deferred.make<void>();
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          awaitActiveSteerDelivery: () => Effect.never,
          streamStoredEventsFrom: (input) =>
            input?.eventType === "run.updated"
              ? Stream.fromQueue(runEvents)
              : input?.eventType === "turn-item.updated"
                ? Stream.fromQueue(turnItemEvents)
                : Stream.never,
          hasUnreadSteer: (_id, candidateMessageId) =>
            Effect.sync(() =>
              turnItems.some((item) => {
                const value = item as typeof steer;
                return (
                  value.messageId === candidateMessageId &&
                  value.status === "pending" &&
                  (value.inputIntent === "steer" ||
                    value.inputIntent === "promoted_queued_to_steer")
                );
              }),
            ).pipe(
              Effect.tap((unread) =>
                unread ? Deferred.succeed(sawUnread, undefined) : Effect.void,
              ),
            ),
          getThreadRecords: (_id, fields, filter) =>
            Effect.gen(function* () {
              const requestedRunIds = filter?.runIds;
              const requestedMessageIds = filter?.messageIds;
              const requestedMessageRunIds = filter?.messageRunIds;
              if (
                (fields as ReadonlyArray<string>).includes("messages") &&
                requestedMessageIds?.includes(messageId)
              ) {
                if (messages[0]?.runId === activeId)
                  yield* Deferred.succeed(initialRead, undefined);
              }
              return {
                thread: { id: threadId, projectId, deletedAt: null },
                runs: (fields as ReadonlyArray<string>).includes("runs")
                  ? requestedRunIds === undefined
                    ? runs
                    : runs.filter((candidate) => requestedRunIds.includes(candidate.id))
                  : [],
                messages: (fields as ReadonlyArray<string>).includes("messages")
                  ? messages.filter(
                      (candidate) =>
                        (requestedMessageIds === undefined ||
                          requestedMessageIds.includes(candidate.id)) &&
                        (requestedMessageRunIds === undefined ||
                          requestedMessageRunIds.includes(candidate.runId)),
                    )
                  : [],
                turnItems: (fields as ReadonlyArray<string>).includes("turnItems") ? turnItems : [],
                subagents: [],
                providerThreads: [],
              } as unknown as OrchestrationV2ThreadProjection;
            }),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const waiter = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId: originalId,
        untilDelegatedWorkSettled: true,
        timeoutMs: 15_000,
      })
      .pipe(Effect.forkChild);
    yield* Deferred.await(initialRead);

    const activeInterrupted = makeRun({
      id: activeId,
      ordinal: 1,
      status: "interrupted",
      userMessageId: MessageId.make("message:thread-management:wait-unread-steer:active"),
      startedAt: at(0),
      completedAt: at(1),
    });
    runs = [activeInterrupted, runs[1]!];
    yield* Queue.offer(runEvents, stored(1, { type: "run.updated", payload: activeInterrupted }));
    yield* Deferred.await(sawUnread);
    for (let tick = 0; tick < 5; tick++) yield* Effect.yieldNow;
    expect(waiter.pollUnsafe()).toBeUndefined();

    steer = { ...steer, status: "cancelled", completedAt: at(2) };
    turnItems = [steer];
    yield* Queue.offer(
      turnItemEvents,
      stored(2, {
        type: "turn-item.updated",
        payload: {
          id: steer.id,
          type: "user_message",
          threadId,
          runId: steer.runId,
          messageId: steer.messageId,
          status: "cancelled",
          completedAt: at(2),
        },
      }),
    );
    const waited = yield* Fiber.join(waiter);
    expect(waited).toMatchObject({ timedOut: false, resultRun: { id: activeId } });
  }),
);

it.effect.each([
  "live",
  "no-match",
  "no-match-clear",
  "no-session",
  "unsupported-runtime",
] as const)(
  "marks background work awaited on the thread's active provider thread with state %s",
  (state) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:background-wait");
      const providerThreadId = ProviderThreadId.make("provider-thread:background-wait");
      const providerSessionId = ProviderSessionId.make("provider-session:background-wait");
      const driver = ProviderDriverKind.make("claudeAgent");
      const now = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [{ taskId: "tests", kind: "command" }],
        contextUsage: null,
        nativeMetadata: null,
        createdAt: now,
        updatedAt: now,
      };
      const calls: Array<{ providerThreadId: ProviderThreadId; awaited: boolean }> = [];
      const runtime = {
        driver,
        providerSessionId,
        ...(state === "unsupported-runtime"
          ? {}
          : {
              awaitBackgroundTasks: (input: {
                readonly providerThread: OrchestrationV2ProviderThread;
                readonly taskIds: ReadonlyArray<string>;
                readonly awaited: boolean;
              }) =>
                Effect.sync(() => {
                  calls.push({
                    providerThreadId: input.providerThread.id,
                    awaited: input.awaited,
                  });
                  return { matched: input.taskIds.filter((taskId) => taskId === "tests") };
                }),
            }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(Orchestrator.OrchestratorV2)({
              recoveredQuestionPending: () => Effect.succeed(false),
              getThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: threadId,
                    deletedAt: null,
                    activeProviderThreadId: providerThreadId,
                  },
                  providerThreads: [providerThread],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              get: () =>
                Effect.succeed(state === "no-session" ? Option.none() : Option.some(runtime)),
            }),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service
          .awaitBackgroundTasks({
            threadId,
            taskIds: state.startsWith("no-match") ? ["finished"] : ["tests", "finished"],
            awaited: state !== "no-match-clear",
          })
          .pipe(Effect.result);
      }).pipe(Effect.provide(Layer.merge(layerTest, ThreadCommandExecutor.layer)));

      if (state === "live") {
        expect(result).toMatchObject({
          success: { matched: ["tests"], unmatched: ["finished"] },
        });
        expect(calls).toEqual([{ providerThreadId, awaited: true }]);
      } else if (state === "no-match") {
        expect(result).toMatchObject({
          failure: { _tag: "ThreadManagementBackgroundWaitError", reason: "unmatched" },
        });
        expect(calls).toEqual([{ providerThreadId, awaited: true }]);
      } else if (state === "no-match-clear") {
        expect(result).toMatchObject({ success: { matched: [], unmatched: ["finished"] } });
        expect(calls).toEqual([{ providerThreadId, awaited: false }]);
      } else {
        expect(result).toMatchObject({
          failure: {
            _tag: "ThreadManagementBackgroundWaitError",
            reason: state === "no-session" ? "unavailable" : "unsupported",
          },
        });
        expect(calls).toEqual([]);
      }
    }),
);

it("a busy background wait names the Cox tool for both awaited flags", () => {
  for (const awaited of [true, false]) {
    const error = new ThreadManagementService.ThreadManagementBackgroundWaitError({
      threadId: ThreadId.make("thread:thread-management:background-wait"),
      reason: "failed",
      awaited,
    });
    expect(error.message).toContain("cox_background_wait");
    expect(error.message).toContain("Cox did not record");
    expect(error.message).not.toContain("t3_background_wait");
    expect(error.message).not.toContain("T3 did not record");
  }
});

it("an unmatched background wait says Workflow IDs already keep the thread working", () => {
  const error = new ThreadManagementService.ThreadManagementBackgroundWaitError({
    threadId: ThreadId.make("thread:thread-management:background-wait"),
    reason: "unmatched",
  });
  expect(error.message).toContain("Workflow");
  const foreground = new ThreadManagementService.ThreadManagementBackgroundWaitError({
    threadId: ThreadId.make("thread:thread-management:background-wait"),
    reason: "unmatched",
    unmatchedKind: "foreground_subagent",
  });
  expect(foreground.message).toContain("subagent that started them");
});

it.effect("routes native side questions to the active provider runtime", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:native-side-question");
    const providerThreadId = ProviderThreadId.make("provider-thread:native-side-question");
    const providerSessionId = ProviderSessionId.make("provider-session:native-side-question");
    const driver = ProviderDriverKind.make("omp");
    const instanceId = ProviderInstanceId.make("omp");
    const now = yield* DateTime.now;
    const providerThread: OrchestrationV2ProviderThread = {
      id: providerThreadId,
      driver,
      providerInstanceId: instanceId,
      providerSessionId,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      pendingBackgroundTasks: [],
      contextUsage: null,
      nativeMetadata: null,
      createdAt: now,
      updatedAt: now,
    };
    const record = {
      id: "btw-1",
      leafId: "native-thread",
      question: "Why?",
      answer: "",
      status: "running" as const,
      createdAt: 1,
      updatedAt: 1,
    };
    const calls: Array<Record<string, unknown>> = [];
    const runtime = {
      instanceId,
      driver,
      providerSessionId,
      nativeSideQuestionAsk: (input: {
        readonly providerThread: OrchestrationV2ProviderThread;
        readonly question: string;
        readonly recordId?: string;
        readonly inject?: boolean;
      }) =>
        Effect.sync(() => {
          calls.push({ kind: "ask", ...input });
          return { record };
        }),
      nativeSideQuestionCancel: (input: {
        readonly providerThread: OrchestrationV2ProviderThread;
        readonly recordId?: string;
      }) =>
        Effect.sync(() => {
          calls.push({ kind: "cancel", ...input });
          return { cancelled: true };
        }),
      nativeSideQuestionHistory: (input: {
        readonly providerThread: OrchestrationV2ProviderThread;
      }) =>
        Effect.sync(() => {
          calls.push({ kind: "history", ...input });
          return { records: [record] };
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            recoveredQuestionPending: () => Effect.succeed(false),
            getThreadRecords: () =>
              Effect.succeed({
                thread: {
                  id: threadId,
                  deletedAt: null,
                  activeProviderThreadId: providerThreadId,
                },
                providerThreads: [providerThread],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            get: () => Effect.succeedSome(runtime),
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const results = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const asked = yield* service.nativeSideQuestionAsk({
        threadId,
        question: "Why?",
        inject: true,
      });
      const cancelled = yield* service.nativeSideQuestionCancel({
        threadId,
        recordId: "btw-1",
      });
      const history = yield* service.nativeSideQuestionHistory({ threadId });
      return { asked, cancelled, history };
    }).pipe(Effect.provide(Layer.merge(layerTest, ThreadCommandExecutor.layer)));

    expect(results).toMatchObject({
      asked: { record },
      cancelled: { cancelled: true },
      history: { records: [record] },
    });
    expect(calls).toMatchObject([
      { kind: "ask", question: "Why?", inject: true, providerThread: { id: providerThreadId } },
      { kind: "cancel", recordId: "btw-1", providerThread: { id: providerThreadId } },
      { kind: "history", providerThread: { id: providerThreadId } },
    ]);
  }),
);

function ompControlFixture(input: {
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly providerThread?: Readonly<Record<string, unknown>>;
  readonly thread?: Readonly<Record<string, unknown>>;
  readonly pendingRollback?: boolean;
  readonly runs?: ReadonlyArray<Pick<OrchestrationV2Run, "status">>;
  readonly providerTurns?: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "status">>;
  readonly recordForRead?: (
    records: OrchestrationV2ThreadProjection,
    readIndex: number,
  ) => OrchestrationV2ThreadProjection;
}) {
  const threadId = ThreadId.make("thread:omp-control");
  const providerThreadId = ProviderThreadId.make("provider-thread:omp-control");
  const providerSessionId = ProviderSessionId.make("provider-session:omp-control");
  const providerInstanceId = ProviderInstanceId.make("ompControl");
  const driver = ProviderDriverKind.make("omp");
  const providerThread = {
    id: providerThreadId,
    appThreadId: threadId,
    driver,
    providerInstanceId,
    providerSessionId,
    nativeThreadRef: { driver, nativeId: "native-omp", strength: "strong" },
    ...input.providerThread,
  };
  const thread = {
    id: threadId,
    deletedAt: null,
    archivedAt: null,
    activeProviderThreadId: providerThreadId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    ...input.thread,
  };
  const baseRecords = {
    thread,
    providerThreads: [providerThread],
    runs: input.runs ?? [],
    providerTurns: input.providerTurns ?? [],
  } as unknown as OrchestrationV2ThreadProjection;
  let recordReads = 0;
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadRecords: (_threadId, fields) =>
            Effect.sync(() => {
              const readIndex = recordReads++;
              const records = input.recordForRead?.(baseRecords, readIndex) ?? baseRecords;
              return {
                ...records,
                runs: fields.some((field) => field === "runs") ? (records.runs ?? []) : [],
                providerTurns: fields.some((field) => field === "providerTurns")
                  ? (records.providerTurns ?? [])
                  : [],
              };
            }),
          hasPendingRollback: () => Effect.succeed(input.pendingRollback ?? false),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          get: () => Effect.succeedSome(input.runtime),
        }),
      ),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(layerReceiptsTest),
  );
  return { threadId, providerThreadId, providerSessionId, providerInstanceId, layerTest };
}

const ompControlStubRuntime = (calls: Array<unknown>) =>
  ({
    instanceId: ProviderInstanceId.make("ompControl"),
    driver: ProviderDriverKind.make("omp"),
    providerSessionId: ProviderSessionId.make("provider-session:omp-control"),
    ompControl: (input: unknown) =>
      Effect.sync(() => {
        calls.push(input);
        return {
          goal: null,
          queue: null,
          goalSupported: false,
        };
      }),
  }) as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;

it.effect("routes omp controls to the active Oh My Pi runtime", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const result = {
      goal: null,
      queue: null,
      cacheWarming: "off" as const,
      autoRetry: true,
      retrying: false,
      memory: {
        backend: "local",
        active: true,
        writable: true,
        searchable: true,
        stored: 1,
        queued: false,
      },
      goalSupported: true,
    };
    const runtime = {
      instanceId: ProviderInstanceId.make("ompControl"),
      driver: ProviderDriverKind.make("omp"),
      providerSessionId: ProviderSessionId.make("provider-session:omp-control"),
      ompControl: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return result;
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = ompControlFixture({ runtime });
    const action = { type: "memorySave" as const, content: "Remember the project setup." };
    const actual = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* service.ompControl({ threadId: fixture.threadId, action });
    }).pipe(Effect.provide(fixture.layerTest));
    expect(actual).toEqual(result);
    expect(calls).toMatchObject([
      {
        providerThread: { id: fixture.providerThreadId },
        action: { type: "memorySave", content: "Remember the project setup." },
      },
    ]);
  }),
);

const ompControlOwnershipCases: ReadonlyArray<{
  readonly label: string;
  readonly providerThread?: Readonly<Record<string, unknown>>;
  readonly thread?: Readonly<Record<string, unknown>>;
}> = [
  {
    label: "the active provider thread belongs to another driver",
    providerThread: { driver: ProviderDriverKind.make("omo") },
  },
  {
    label: "the active provider thread belongs to another thread",
    providerThread: { appThreadId: ThreadId.make("thread:other-omp-control") },
  },
  {
    label: "the thread points at another provider thread",
    thread: { activeProviderThreadId: ProviderThreadId.make("provider-thread:other-omp") },
  },
];

it.effect.each(ompControlOwnershipCases)(
  "omp control rejects $label",
  ({ providerThread, thread }) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const runtime = {
        instanceId: ProviderInstanceId.make("ompControl"),
        driver: ProviderDriverKind.make("omp"),
        providerSessionId: ProviderSessionId.make("provider-session:omp-control"),
        ompControl: (input: unknown) =>
          Effect.sync(() => {
            calls.push(input);
            return {
              goal: null,
              queue: null,
              goalSupported: false,
            };
          }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const fixture = ompControlFixture({
        runtime,
        ...(providerThread === undefined ? {} : { providerThread }),
        ...(thread === undefined ? {} : { thread }),
      });
      const failure = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* Effect.flip(
          service.ompControl({ threadId: fixture.threadId, action: { type: "inspect" } }),
        );
      }).pipe(Effect.provide(fixture.layerTest));
      expect(failure).toMatchObject({
        _tag: "OrchestrationV2OmpControlError",
        message: expect.stringContaining("Oh My Pi"),
      });
      expect(calls).toEqual([]);
    }),
);

it.effect("omp control rejects a runtime that does not match the active provider thread", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const runtime = {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      providerSessionId: ProviderSessionId.make("provider-session:omp-control"),
      ompControl: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return {
            goal: null,
            queue: null,
            goalSupported: false,
          };
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = ompControlFixture({ runtime });
    const failure = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* Effect.flip(
        service.ompControl({ threadId: fixture.threadId, action: { type: "inspect" } }),
      );
    }).pipe(Effect.provide(fixture.layerTest));
    expect(failure).toMatchObject({
      _tag: "OrchestrationV2OmpControlError",
      message: expect.stringContaining("not live"),
    });
    expect(calls).toEqual([]);
  }),
);

it.effect.each([
  { runtimeMode: "approval-required", interactionMode: "default" },
  { runtimeMode: "full-access", interactionMode: "plan" },
])(
  "omp control rejects memory writes outside full-access Default ($runtimeMode/$interactionMode)",
  ({ runtimeMode, interactionMode }) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const runtime = {
        instanceId: ProviderInstanceId.make("ompControl"),
        driver: ProviderDriverKind.make("omp"),
        providerSessionId: ProviderSessionId.make("provider-session:omp-control"),
        ompControl: (input: unknown) =>
          Effect.sync(() => {
            calls.push(input);
            return {
              goal: null,
              queue: null,
              goalSupported: false,
            };
          }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const fixture = ompControlFixture({
        runtime,
        thread: { runtimeMode, interactionMode },
      });
      const failure = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* Effect.flip(
          service.ompControl({
            threadId: fixture.threadId,
            action: { type: "memorySave", content: "Remember this." },
          }),
        );
      }).pipe(Effect.provide(fixture.layerTest));
      expect(failure).toMatchObject({
        _tag: "OrchestrationV2OmpControlError",
        message: expect.stringContaining("Default"),
      });
      expect(calls).toEqual([]);
    }),
);

it.effect("omp control blocks mutating controls during a pending checkpoint rollback", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const runtime = {
      instanceId: ProviderInstanceId.make("ompControl"),
      driver: ProviderDriverKind.make("omp"),
      providerSessionId: ProviderSessionId.make("provider-session:omp-control"),
      ompControl: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return {
            goal: null,
            queue: null,
            goalSupported: false,
          };
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = ompControlFixture({
      runtime,
      thread: { rollbackRequestId: CommandId.make("command:omp-control-rollback") },
      pendingRollback: true,
    });
    const failure = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* Effect.flip(
        service.ompControl({
          threadId: fixture.threadId,
          action: { type: "goal", op: "create", objective: "Finish the task." },
        }),
      );
    }).pipe(Effect.provide(fixture.layerTest));
    expect(failure).toMatchObject({
      _tag: "OrchestrationV2OmpControlError",
      message: expect.stringContaining("checkpoint rollback"),
    });
    expect(calls).toEqual([]);
  }),
);

it.effect("omp control refuses mutating actions on a limited connection without dispatching", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const runtime = {
      instanceId: ProviderInstanceId.make("ompControl"),
      driver: ProviderDriverKind.make("omp"),
      providerSessionId: ProviderSessionId.make("provider-session:omp-control"),
      ompControl: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return {
            goal: null,
            queue: null,
            goalSupported: false,
          };
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = ompControlFixture({ runtime });
    const actions: ReadonlyArray<OrchestrationV2OmpControlInput["action"]> = [
      { type: "goal", op: "resume" },
      { type: "memorySave", content: "Remember this." },
      { type: "goal", op: "pause" },
      { type: "cache", mode: "idle" },
      { type: "goalBudget", expectedId: "goal-1", tokenBudget: 2000 },
      { type: "loopStart", limit: { kind: "iterations", iterations: 2 } },
      { type: "loopOff" },
      { type: "loopPause" },
      { type: "textTools", op: "on", expectedModel: "provider/model" },
      { type: "localMemoryEdit", revision: "rev-1", index: 0, content: "Lesson" },
    ];
    const failures = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const flipped = actions.map((action) =>
        Effect.flip(service.ompControl({ threadId: fixture.threadId, action })),
      );
      return yield* Effect.all(flipped);
    }).pipe(
      Effect.provideService(DispatchModeLimit, {
        runtimeMode: "approval-required",
        interactionMode: "plan",
      }),
      Effect.provide(fixture.layerTest),
    );
    expect(failures).toHaveLength(actions.length);
    expect(failures.every((failure) => failure._tag === "OrchestrationV2OmpControlError")).toBe(
      true,
    );
    expect(failures).toMatchObject(
      actions.map(() => ({
        _tag: "OrchestrationV2OmpControlError",
        message: expect.stringContaining("thread mode"),
      })),
    );
    expect(calls).toEqual([]);
  }),
);

it.effect("omp control rejects writes on an archived thread while allowing reads", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const runtime = {
      instanceId: ProviderInstanceId.make("ompControl"),
      driver: ProviderDriverKind.make("omp"),
      providerSessionId: ProviderSessionId.make("provider-session:omp-control"),
      ompControl: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return {
            goal: null,
            queue: null,
            goalSupported: false,
          };
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = ompControlFixture({
      runtime,
      thread: { archivedAt: "2026-12-22T00:00:00.000Z" },
    });
    const result = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const inspected = yield* service.ompControl({
        threadId: fixture.threadId,
        action: { type: "inspect" },
      });
      const failure = yield* Effect.flip(
        service.ompControl({
          threadId: fixture.threadId,
          action: { type: "memorySave", content: "Remember this." },
        }),
      );
      return { inspected, failure };
    }).pipe(Effect.provide(fixture.layerTest));
    expect(result.inspected).toMatchObject({ goalSupported: false });
    expect(result.failure).toMatchObject({
      _tag: "OrchestrationV2OmpControlError",
      message: expect.stringContaining("Unarchive"),
    });
    expect(calls).toHaveLength(1);
  }),
);

const ompControlReadOnlyActions: ReadonlyArray<{
  readonly label: string;
  readonly action: OrchestrationV2OmpControlInput["action"];
}> = [
  { label: "inspect", action: { type: "inspect" } },
  { label: "goal get", action: { type: "goal", op: "get" } },
  { label: "memoryStatus", action: { type: "memoryStatus" } },
  { label: "memorySearch", action: { type: "memorySearch", query: "setup" } },
  {
    label: "textTools status",
    action: { type: "textTools", op: "status", expectedModel: "provider/model" },
  },
  { label: "localMemoryRead", action: { type: "localMemoryRead" } },
];

it.effect.each(ompControlReadOnlyActions)(
  "omp control allows read-only $label on a limited archived thread with pending rollback",
  ({ action }) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const fixture = ompControlFixture({
        runtime: ompControlStubRuntime(calls),
        thread: {
          archivedAt: "2026-12-22T00:00:00.000Z",
          rollbackRequestId: CommandId.make("command:omp-control-rollback"),
        },
        pendingRollback: true,
        runs: [{ status: "running" }],
        providerTurns: [{ status: "running" }],
      });
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service.ompControl({ threadId: fixture.threadId, action });
      }).pipe(
        Effect.provideService(DispatchModeLimit, {
          runtimeMode: "approval-required",
          interactionMode: "plan",
        }),
        Effect.provide(fixture.layerTest),
      );
      expect(result).toMatchObject({ goalSupported: false });
      expect(calls).toHaveLength(1);
    }),
);

const ompControlFullAccessActions: ReadonlyArray<{
  readonly label: string;
  readonly action: OrchestrationV2OmpControlInput["action"];
}> = [
  {
    label: "localMemoryEdit",
    action: { type: "localMemoryEdit", revision: "rev-1", index: 0, content: "Lesson" },
  },
  {
    label: "textTools on",
    action: { type: "textTools", op: "on", expectedModel: "provider/model" },
  },
  {
    label: "textTools off",
    action: { type: "textTools", op: "off", expectedModel: "provider/model" },
  },
  {
    label: "textTools reset",
    action: { type: "textTools", op: "reset", expectedModel: "provider/model" },
  },
  {
    label: "conditional loopStart",
    action: {
      type: "loopStart",
      limit: { kind: "iterations", iterations: 2 },
      condition: { command: "test -f done", until: true },
    },
  },
];

const ompControlRestrictedModes = [
  { runtimeMode: "approval-required", interactionMode: "default" },
  { runtimeMode: "full-access", interactionMode: "plan" },
] as const;

const ompControlFullAccessCases = ompControlRestrictedModes.flatMap((modes) =>
  ompControlFullAccessActions.map(({ label, action }) => ({ ...modes, label, action })),
);

it.effect.each(ompControlFullAccessCases)(
  "omp control rejects $label outside full-access Default ($runtimeMode/$interactionMode)",
  ({ runtimeMode, interactionMode, action }) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const fixture = ompControlFixture({
        runtime: ompControlStubRuntime(calls),
        thread: { runtimeMode, interactionMode },
      });
      const failure = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* Effect.flip(service.ompControl({ threadId: fixture.threadId, action }));
      }).pipe(Effect.provide(fixture.layerTest));
      expect(failure).toMatchObject({
        _tag: "OrchestrationV2OmpControlError",
        message: expect.stringContaining("full access in Default mode"),
      });
      expect(calls).toEqual([]);
    }),
);

it.effect.each(ompControlRestrictedModes)(
  "omp control allows a loop without a shell condition outside full-access Default ($runtimeMode/$interactionMode)",
  ({ runtimeMode, interactionMode }) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const fixture = ompControlFixture({
        runtime: ompControlStubRuntime(calls),
        thread: { runtimeMode, interactionMode },
      });
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service.ompControl({
          threadId: fixture.threadId,
          action: { type: "loopStart", limit: { kind: "iterations", iterations: 2 } },
        });
      }).pipe(Effect.provide(fixture.layerTest));
      expect(result).toMatchObject({ goalSupported: false });
      expect(calls).toHaveLength(1);
    }),
);

const ompControlIdleActions: ReadonlyArray<{
  readonly label: string;
  readonly action: OrchestrationV2OmpControlInput["action"];
}> = [
  {
    label: "loopStart",
    action: { type: "loopStart", limit: { kind: "iterations", iterations: 2 } },
  },
  {
    label: "textTools on",
    action: { type: "textTools", op: "on", expectedModel: "provider/model" },
  },
  {
    label: "textTools off",
    action: { type: "textTools", op: "off", expectedModel: "provider/model" },
  },
  {
    label: "textTools reset",
    action: { type: "textTools", op: "reset", expectedModel: "provider/model" },
  },
  {
    label: "localMemoryEdit",
    action: { type: "localMemoryEdit", revision: "rev-1", index: 0, content: "Lesson" },
  },
];

it.effect.each(ompControlIdleActions)(
  "omp control waits for idle records before $label",
  ({ action }) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const fixture = ompControlFixture({
        runtime: ompControlStubRuntime(calls),
        runs: [{ status: "running" }],
      });
      const failure = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* Effect.flip(service.ompControl({ threadId: fixture.threadId, action }));
      }).pipe(Effect.provide(fixture.layerTest));
      expect(failure).toMatchObject({
        _tag: "OrchestrationV2OmpControlError",
        message: expect.stringContaining("Wait for the current turn to finish"),
      });
      expect(calls).toEqual([]);
    }),
);

it.effect.each([
  { label: "a queued run", runs: [{ status: "queued" as const }], providerTurns: [] },
  { label: "a waiting run", runs: [{ status: "waiting" as const }], providerTurns: [] },
  {
    label: "a pending provider turn",
    runs: [],
    providerTurns: [{ status: "pending" as const }],
  },
  {
    label: "a running provider turn",
    runs: [],
    providerTurns: [{ status: "running" as const }],
  },
])("omp control refuses localMemoryEdit while the thread has $label", ({ runs, providerTurns }) =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const fixture = ompControlFixture({
      runtime: ompControlStubRuntime(calls),
      runs,
      providerTurns,
    });
    const failure = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* Effect.flip(
        service.ompControl({
          threadId: fixture.threadId,
          action: {
            type: "localMemoryEdit",
            revision: "rev-1",
            index: 0,
            content: "Lesson",
          },
        }),
      );
    }).pipe(Effect.provide(fixture.layerTest));
    expect(failure).toMatchObject({
      _tag: "OrchestrationV2OmpControlError",
      message: expect.stringContaining("Wait for the current turn to finish"),
    });
    expect(calls).toEqual([]);
  }),
);

const ompControlLoopStateActions: ReadonlyArray<{
  readonly label: string;
  readonly action: OrchestrationV2OmpControlInput["action"];
}> = [
  { label: "loopOff", action: { type: "loopOff" } },
  { label: "loopPause", action: { type: "loopPause" } },
];

it.effect.each(ompControlLoopStateActions)(
  "omp control allows $label while a turn is running",
  ({ action }) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const fixture = ompControlFixture({
        runtime: ompControlStubRuntime(calls),
        runs: [{ status: "running" }],
        providerTurns: [{ status: "running" }],
      });
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service.ompControl({ threadId: fixture.threadId, action });
      }).pipe(Effect.provide(fixture.layerTest));
      expect(result).toMatchObject({ goalSupported: false });
      expect(calls).toHaveLength(1);
    }),
);

const ompControlNewMutatingActions: ReadonlyArray<{
  readonly label: string;
  readonly action: OrchestrationV2OmpControlInput["action"];
}> = [
  {
    label: "goalBudget",
    action: { type: "goalBudget", expectedId: "goal-1", tokenBudget: 2000 },
  },
  {
    label: "loopStart",
    action: { type: "loopStart", limit: { kind: "iterations", iterations: 2 } },
  },
  { label: "loopOff", action: { type: "loopOff" } },
  { label: "loopPause", action: { type: "loopPause" } },
  {
    label: "textTools on",
    action: { type: "textTools", op: "on", expectedModel: "provider/model" },
  },
  {
    label: "localMemoryEdit",
    action: { type: "localMemoryEdit", revision: "rev-1", index: 0, content: "Lesson" },
  },
];

it.effect.each(ompControlNewMutatingActions)(
  "omp control blocks $label during a pending checkpoint rollback",
  ({ action }) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const fixture = ompControlFixture({
        runtime: ompControlStubRuntime(calls),
        thread: { rollbackRequestId: CommandId.make("command:omp-control-rollback") },
        pendingRollback: true,
      });
      const failure = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* Effect.flip(service.ompControl({ threadId: fixture.threadId, action }));
      }).pipe(Effect.provide(fixture.layerTest));
      expect(failure).toMatchObject({
        _tag: "OrchestrationV2OmpControlError",
        message: expect.stringContaining("checkpoint rollback"),
      });
      expect(calls).toEqual([]);
    }),
);

it.effect(
  "omp control rejects a control when the active Oh My Pi session changed under the lock",
  () =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      let readings = 0;
      const fixture = ompControlFixture({
        runtime: ompControlStubRuntime(calls),
        recordForRead: (records) => {
          readings += 1;
          if (readings === 1) return records;
          return {
            ...records,
            providerThreads: records.providerThreads.map((providerThread) => ({
              ...providerThread,
              providerSessionId: ProviderSessionId.make("provider-session:changed"),
            })),
          };
        },
      });
      const failure = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* Effect.flip(
          service.ompControl({
            threadId: fixture.threadId,
            action: { type: "localMemoryEdit", revision: "rev-1", index: 0, content: "Lesson" },
          }),
        );
      }).pipe(Effect.provide(fixture.layerTest));
      expect(failure).toMatchObject({
        _tag: "OrchestrationV2OmpControlError",
        message: expect.stringContaining("[stale_leaf]"),
      });
      expect(calls).toEqual([]);
      expect(readings).toBe(2);
    }),
);

it.effect.each([
  { status: "completed" as const, followUp: "none", settles: true },
  { status: "failed" as const, followUp: "none", settles: false },
  { status: "interrupted" as const, followUp: "none", settles: false },
  { status: "completed" as const, followUp: "notification", settles: true },
  { status: "completed" as const, followUp: "replayed-notification", settles: true },
  { status: "completed" as const, followUp: "delegated", settles: true },
  { status: "completed" as const, followUp: "failed-notification", settles: false },
  { status: "completed" as const, followUp: "held-notification", settles: true },
  { status: "completed" as const, followUp: "user", settles: false },
  { status: "completed" as const, followUp: "steered-notification", settles: false },
])("settleAfterRun handles $status with $followUp follow-up", ({ status, followUp, settles }) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:settle-after-run");
    const threadId = ThreadId.make("thread:thread-management:settle-after-run");
    const runId = RunId.make("run:thread-management:settle-after-run");
    const followUpId = RunId.make(`${runId}:follow-up`);
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const replayRejected = yield* Deferred.make<void>();
    let sequence = 0;
    let sequenceReads = 0;
    let rejectedCommandId: CommandId | undefined;
    const runs = [{ id: runId, ordinal: 1, status, userMessageId: MessageId.make("original") }];
    const nextRun = {
      id: followUpId,
      ordinal: 2,
      status: "running" as OrchestrationV2Run["status"],
      userMessageId: MessageId.make("follow-up"),
    };
    const dispatched: Array<string> = [];
    let raced = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadEventSequence: () =>
            Effect.sync(() => {
              if (followUp === "replayed-notification" && sequenceReads++ === 2) sequence = 1;
              return sequence;
            }),
          closeThreadIfUnchanged: (input) =>
            Effect.gen(function* () {
              if (followUp !== "none" && !raced) {
                raced = true;
                rejectedCommandId = input.commandId;
                return yield* new Orchestrator.OrchestratorDispatchError({
                  commandId: input.commandId,
                  commandType: "thread.settle",
                  cause: "Thread is still running",
                });
              }
              if (followUp === "replayed-notification" && input.commandId === rejectedCommandId) {
                yield* Deferred.succeed(replayRejected, undefined);
                return yield* new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
                  commandId: input.commandId,
                  commandType: "thread.settle",
                  detail: "Thread is still running",
                });
              }
              dispatched.push("thread.settle");
              return "applied" as const;
            }),
          restartContinuationPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.throughSequence !== undefined
              ? Stream.empty
              : Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                ),
          getThreadRecords: (_threadId, _fields, filter) =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: raced ? [...runs, nextRun] : runs,
                  turnItems: [],
                  messages: [
                    { id: MessageId.make("original"), runId, role: "user" as const },
                    {
                      id: nextRun.userMessageId,
                      runId: followUpId,
                      role: "user" as const,
                      ...(followUp.endsWith("notification") ? { notification: {} } : {}),
                      ...(followUp === "delegated" ? { delegatedCompletion: {} } : {}),
                    },
                    { id: MessageId.make("reply"), runId: followUpId, role: "assistant" as const },
                    ...(followUp === "steered-notification"
                      ? [
                          {
                            id: MessageId.make("user-steer"),
                            runId: followUpId,
                            role: "user" as const,
                          },
                        ]
                      : []),
                  ].filter(
                    (message) =>
                      (filter?.messageIds === undefined ||
                        filter.messageIds.includes(message.id)) &&
                      (filter?.messageRunIds === undefined ||
                        filter.messageRunIds.includes(message.runId)) &&
                      (filter?.messageRoles === undefined ||
                        filter.messageRoles.includes(message.role)),
                  ),
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
          dispatch: (command) =>
            Effect.gen(function* () {
              if (followUp !== "none" && !raced) {
                raced = true;
                rejectedCommandId = command.commandId;
                return yield* new Orchestrator.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "Thread is still running",
                });
              }
              if (followUp === "replayed-notification" && command.commandId === rejectedCommandId) {
                yield* Deferred.succeed(replayRejected, undefined);
                return yield* new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: "Thread is still running",
                });
              }
              dispatched.push(command.type);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .settleAfterRun({ projectId, threadId, runId })
      .pipe(Effect.forkChild);
    if (followUp !== "none") {
      yield* Deferred.await(subscribed);
      expect(dispatched).toEqual([]);
      nextRun.status =
        followUp === "failed-notification"
          ? "failed"
          : followUp === "held-notification"
            ? "queued"
            : "completed";
      yield* Queue.offer(events, {
        sequence: 1,
        event: { type: "run.updated", threadId, payload: nextRun },
      } as unknown as OrchestrationV2StoredEvent);
    }
    if (followUp === "replayed-notification") {
      yield* Deferred.await(replayRejected);
      expect(dispatched).toEqual([]);
      sequence = 2;
      yield* Queue.offer(events, {
        sequence,
        event: { type: "run.updated", threadId, payload: nextRun },
      } as unknown as OrchestrationV2StoredEvent);
    }
    yield* Fiber.join(fiber);
    expect(dispatched).toEqual(settles ? ["thread.settle"] : []);
  }),
);

// The agent reads a message steered in after it asked to settle and ends on a question.
it.effect.each(["steer", "promoted_queued_to_steer"] as const)(
  "settleAfterRun keeps the thread open after a %s read once the settle was requested",
  (inputIntent) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:settle-after-steer");
      const threadId = ThreadId.make("thread:thread-management:settle-after-steer");
      const runId = RunId.make("run:thread-management:settle-after-steer");
      yield* TestClock.adjust(Duration.millis(60_000));
      const dispatched: Array<string> = [];
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            recoveredQuestionPending: () => Effect.succeed(false),
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: () => Effect.succeed(false),
            streamStoredEventsFrom: () => Stream.empty,
            getThreadRecords: () =>
              Effect.succeed({
                thread: { id: threadId, projectId, deletedAt: null },
                runs: [{ id: runId, ordinal: 1, status: "completed", userMessageId: "original" }],
                messages: [
                  { id: "original", runId, role: "user" },
                  { id: "steered", runId, role: "user" },
                ],
                turnItems: [
                  {
                    runId,
                    type: "user_message",
                    inputIntent,
                    status: "completed",
                    createdAt: "1970-01-01T00:01:30.000Z",
                    completedAt: "1970-01-01T00:01:30.000Z",
                  },
                ],
              } as unknown as OrchestrationV2ThreadProjection),
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command.type);
                return { sequence: 1, storedEvents: [] } as never;
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      yield* service.settleAfterRun({ projectId, threadId, runId });
      expect(dispatched).toEqual([]);
    }),
);

it.effect.each([
  {
    name: "kills the thread's own agent and ends its turn",
    others: [] as ReadonlyArray<string>,
    killed: true,
    expected: { outcome: "killed", sharedWithThreadIds: [] },
    teardown: ["release"],
  },
  {
    name: "keeps a process another working thread shares and only ends this turn",
    others: ["thread:thread-management:force-stop:other"],
    killed: false,
    expected: {
      outcome: "shared",
      sharedWithThreadIds: ["thread:thread-management:force-stop:other"],
    },
    teardown: ["detach"],
  },
  {
    name: "still settles a finished run's background work in a shared process",
    others: ["thread:thread-management:force-stop:other"],
    killed: false,
    settledRun: true,
    expected: {
      outcome: "shared",
      sharedWithThreadIds: ["thread:thread-management:force-stop:other"],
    },
    teardown: ["detach"],
  },
  {
    name: "detaches when a sibling starts a turn just before the session is released",
    others: [] as ReadonlyArray<string>,
    killed: false,
    siblingBusy: true,
    expected: { outcome: "shared", sharedWithThreadIds: [] },
    teardown: ["release", "detach"],
  },
  {
    name: "reports a teardown that has not finished in time as still releasing",
    others: [] as ReadonlyArray<string>,
    killed: false,
    releaseHangs: true,
    expected: { outcome: "releasing", sharedWithThreadIds: [] },
    teardown: ["release"],
  },
])("Force stop $name", ({ others, killed, expected, teardown, ...row }) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop");
    const providerSessionId = ProviderSessionId.make("provider-session:force-stop");
    const providerThreadId = ProviderThreadId.make("provider-thread:force-stop");
    const runId = RunId.make("run:thread-management:force-stop");
    const dispatched: Array<OrchestrationV2Command | { readonly type: string }> = [];
    const teardowns: Array<string> = [];
    const tornDown = yield* Deferred.make<void>();
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          isLive: () => Effect.succeed(true),
          otherWorkingThreads: () => Effect.succeed(others.map((id) => ThreadId.make(id))),
          releaseUnlessBusy: () =>
            Effect.sync(() => teardowns.push("release")).pipe(
              Effect.andThen(
                "releaseHangs" in row ? Effect.never : Effect.succeed(!("siblingBusy" in row)),
              ),
            ),
          detach: () =>
            Effect.sync(() => teardowns.push("detach")).pipe(
              Effect.andThen(Deferred.succeed(tornDown, undefined)),
              Effect.asVoid,
            ),
        }),
      ),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, deletedAt: null },
              runs: [
                {
                  id: runId,
                  ordinal: 1,
                  status: "settledRun" in row ? "completed" : "running",
                  activeAttemptId: "attempt",
                },
                // A queued follow-up neither supersedes the request nor becomes the target.
                { id: RunId.make("run:queued-follow-up"), ordinal: 2, status: "queued" },
              ],
              providerThreads: [{ id: providerThreadId, appThreadId: threadId, providerSessionId }],
              providerTurns: [
                {
                  id: "provider-turn:force-stop",
                  providerThreadId,
                  runAttemptId: "attempt",
                  status: "settledRun" in row ? "completed" : "running",
                },
              ],
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.succeed(killed),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const stopping = yield* service.forceStopThread({ threadId, runId }).pipe(Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(stopping)).toEqual(expected);
      expect(dispatched).toMatchObject([
        {
          type: "thread.background-work.settle",
          providerThreadId,
          reason: "Force stopped by user",
        },
      ]);
      if (teardown.at(-1) === "detach") yield* Deferred.await(tornDown);
      expect(teardowns).toEqual(teardown);
    }).pipe(Effect.provide(layerTest));
  }),
);

it.effect("sendToThread with steer starts a turn when no turn is running", () => {
  const projectId = ProjectId.make("project:thread-management:steer-idle");
  const threadId = ThreadId.make("thread:thread-management:steer-idle");
  const messageId = MessageId.make("message:thread-management:steer-idle");
  const runId = RunId.make("run:thread-management:steer-idle");
  const dispatched: Array<OrchestrationV2Command | { readonly type: string }> = [];
  const now = DateTime.makeUnsafe(0);
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        recoveredQuestionPending: () => Effect.succeed(false),
        getThreadRecords: (_id, fields, filter) =>
          Effect.succeed({
            thread: {
              id: threadId,
              projectId,
              deletedAt: null,
              archivedAt: null,
              worktreePath: null,
              modelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "test",
              },
            },
            runs:
              filter?.messageIds === undefined
                ? []
                : [
                    {
                      id: runId,
                      threadId,
                      ordinal: 1,
                      status: "queued",
                      userMessageId: messageId,
                      restartContinuationOfRunId: null,
                    },
                  ],
            providerTurns: [],
            messages:
              filter?.messageIds === undefined
                ? []
                : [
                    {
                      id: messageId,
                      threadId,
                      role: "user",
                      text: "steer",
                      runId,
                      createdAt: now,
                    },
                  ],
            turnItems:
              filter?.messageIds === undefined
                ? []
                : [
                    {
                      type: "user_message",
                      messageId,
                      inputIntent: "turn_start",
                      status: "pending",
                      runId,
                    },
                  ],
            subagents: [],
            providerThreads: [],
          } as unknown as OrchestrationV2ThreadProjection),
        dispatch: (command) =>
          Effect.sync(() => {
            dispatched.push(command);
            return { sequence: 1, storedEvents: [] } as never;
          }),
      }),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(layerReceiptsTest),
  );
  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const send = (mode: "steer" | "restart", key: string) =>
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`command:steer-idle:${key}`),
        messageId,
        text: "steer",
        attachments: [],
        mode,
        createdBy: "agent",
        creationSource: "mcp",
      });
    const error = yield* Effect.flip(send("restart", "restart"));
    expect(error._tag).toBe("ThreadManagementNoSteerableRunError");
    expect(dispatched).toEqual([]);

    const started = yield* send("steer", "steer");
    expect(started.delivery).toBe("started");
    expect(dispatched).toMatchObject([
      {
        type: "message.dispatch",
        dispatchMode: { type: "start_immediately" },
        deliveryIntent: "auto",
      },
    ]);
  }).pipe(Effect.provide(layerTest));
});

it("a finished run that restarted other runs' work answers for those runs", () => {
  const makeRun = (
    id: string,
    status: OrchestrationV2Run["status"],
    restartContinuationOfRunId: RunId | null = null,
    lost?: OrchestrationV2Run["restartCancelledBackgroundWork"],
  ) =>
    ({
      id: RunId.make(id),
      ordinal: 1,
      status,
      restartContinuationOfRunId,
      ...(lost === undefined ? {} : { restartCancelledBackgroundWork: lost }),
    }) as unknown as OrchestrationV2Run;
  const awaiting = makeRun("awaiting", "completed");
  const later = makeRun("later", "completed", null, [
    { kind: "shell", label: "build", awaited: true, runId: awaiting.id },
  ]);
  expect(restartContinuedRunIds(later)).toEqual([awaiting.id]);
  expect(restartContinuedRunIds(awaiting)).toEqual([awaiting.id]);

  const interrupted = makeRun("continuation", "interrupted", later.id);
  // Stopping a continuation that only redid `later`'s earlier work leaves the wait answering for `later`.
  expect(answeringRestartContinuation([awaiting, later, interrupted], later).id).toBe(later.id);
});

it.effect("Force stop refuses once a newer run has started, before killing anything", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop-superseded");
    let killed = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, deletedAt: null },
              runs: [
                { id: RunId.make("run:stopped"), ordinal: 1, status: "running" },
                { id: RunId.make("run:newer"), ordinal: 2, status: "running" },
              ],
              providerThreads: [],
              providerTurns: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.sync(() => (killed = true)),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const error = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* Effect.flip(
        service.forceStopThread({ threadId, runId: RunId.make("run:stopped") }),
      );
    }).pipe(Effect.provide(layerTest));
    expect(error.reason).toBe("superseded");
    expect(killed).toBe(false);
  }),
);

it.effect(
  "admits two transcript exports at a time and frees a slot on failure or interruption",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<string>();
      const gates = new Map(
        ["a", "b", "c", "d", "e", "f"].map((id) => [
          id,
          Deferred.makeUnsafe<void, Orchestrator.OrchestratorV2Error>(),
        ]),
      );
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            recoveredQuestionPending: () => Effect.succeed(false),
            getTranscriptByteFloor: () => Effect.succeed(0),
            getThreadSnapshot: (threadId) =>
              Queue.offer(started, threadId).pipe(
                Effect.andThen(Deferred.await(gates.get(threadId)!)),
                Effect.as({
                  schemaVersion: 1,
                  snapshotSequence: 1,
                  projection: {
                    thread: { id: threadId, title: threadId },
                    updatedAt: DateTime.makeUnsafe(0),
                    visibleTurnItems: [],
                  } as unknown as OrchestrationV2ThreadProjection,
                }),
              ),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );

      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const exportThread = (id: string) =>
          threads.getThreadTranscript(ThreadId.make(id)).pipe(
            Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:export")),
            }),
            Effect.forkChild({ startImmediately: true }),
          );
        const a = yield* exportThread("a");
        const b = yield* exportThread("b");
        const c = yield* exportThread("c");
        const d = yield* exportThread("d");
        const e = yield* exportThread("e");
        const f = yield* exportThread("f");
        expect(yield* Queue.takeAll(started)).toEqual(["a", "b"]);

        yield* Fiber.interrupt(c);
        yield* Deferred.fail(
          gates.get("a")!,
          new Orchestrator.OrchestratorProjectionError({ threadId: ThreadId.make("a"), cause: "" }),
        );
        expect(yield* Queue.take(started)).toBe("d");
        yield* Fiber.interrupt(b);
        expect(yield* Queue.take(started)).toBe("e");
        yield* Deferred.succeed(gates.get("d")!, undefined);
        expect(yield* Queue.take(started)).toBe("f");
        yield* Deferred.succeed(gates.get("e")!, undefined);
        yield* Deferred.succeed(gates.get("f")!, undefined);

        expect((yield* Fiber.await(a))._tag).toBe("Failure");
        expect((yield* Fiber.join(d)).threadId).toBe("d");
        expect((yield* Fiber.join(e)).threadId).toBe("e");
        expect((yield* Fiber.join(f)).threadId).toBe("f");
        expect(yield* Queue.size(started)).toBe(0);
      }).pipe(Effect.provide(layerTest));
    }),
);

it.effect.each(["omo", "omp"] as const)(
  "accepts a provider-native %s subagent console request through its live runtime",
  (driverName) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make(`thread:subagent-console:${driverName}`);
      const providerThreadId = ProviderThreadId.make(
        `provider-thread:subagent-console:${driverName}`,
      );
      const providerSessionId = ProviderSessionId.make(
        `provider-session:subagent-console:${driverName}`,
      );
      const subagentId = NodeId.make(`subagent-console:${driverName}`);
      const driver = ProviderDriverKind.make(driverName);
      const providerInstanceId = ProviderInstanceId.make(`${driverName}Console`);
      const calls: Array<
        Parameters<
          NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["omoSubagentConsole"]>
        >[0]
      > = [];
      const runtime = {
        instanceId: providerInstanceId,
        driver,
        providerSessionId,
        omoSubagentConsole: (input: (typeof calls)[number]) =>
          Effect.sync(() => {
            calls.push(input);
            return {
              canSend: true,
              canStop: true,
              transcript: {
                entries: [{ index: 0, kind: "assistant" as const, text: `${driverName} output` }],
                truncated: false,
              },
              transcriptNextByte: 456,
            };
          }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(Orchestrator.OrchestratorV2)({
              recoveredQuestionPending: () => Effect.succeed(false),
              getThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: threadId,
                    deletedAt: null,
                    activeProviderThreadId: providerThreadId,
                  },
                  providerThreads: [
                    {
                      id: providerThreadId,
                      appThreadId: threadId,
                      driver,
                      providerInstanceId,
                      providerSessionId,
                    },
                  ],
                  subagents: [
                    {
                      id: subagentId,
                      threadId,
                      origin: "provider_native",
                      driver,
                      providerInstanceId,
                      providerThreadId,
                      nativeTaskRef: { driver, nativeId: "child-1", strength: "strong" },
                      status: "running",
                      runId: RunId.make(`run:subagent-console:${driverName}`),
                    },
                  ],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              get: () => Effect.succeedSome(runtime),
            }),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service.omoSubagentConsole({
          threadId,
          subagentId,
          action: "inspect",
          transcriptFromByte: 123,
        });
      }).pipe(Effect.provide(layerTest));
      expect(result).toMatchObject({
        canSend: true,
        canStop: true,
        transcriptNextByte: 456,
        transcript: { entries: [{ index: 0, kind: "assistant", text: `${driverName} output` }] },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        nativeTaskId: "child-1",
        action: "inspect",
        transcriptFromByte: 123,
      });
    }),
);

it.effect("names the provider when an OMP subagent console has no live runtime", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:subagent-console:omp-unavailable");
    const providerThreadId = ProviderThreadId.make(
      "provider-thread:subagent-console:omp-unavailable",
    );
    const providerSessionId = ProviderSessionId.make(
      "provider-session:subagent-console:omp-unavailable",
    );
    const subagentId = NodeId.make("subagent-console:omp-unavailable");
    const driver = ProviderDriverKind.make("omp");
    const providerInstanceId = ProviderInstanceId.make("ompConsoleUnavailable");
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            recoveredQuestionPending: () => Effect.succeed(false),
            getThreadRecords: () =>
              Effect.succeed({
                thread: {
                  id: threadId,
                  deletedAt: null,
                  activeProviderThreadId: providerThreadId,
                },
                providerThreads: [
                  {
                    id: providerThreadId,
                    appThreadId: threadId,
                    driver,
                    providerInstanceId,
                    providerSessionId,
                  },
                ],
                subagents: [
                  {
                    id: subagentId,
                    threadId,
                    origin: "provider_native",
                    driver,
                    providerInstanceId,
                    providerThreadId,
                    nativeTaskRef: { driver, nativeId: "child-1", strength: "strong" },
                    status: "running",
                    runId: RunId.make("run:subagent-console:omp-unavailable"),
                  },
                ],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            get: () => Effect.succeedNone,
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const error = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* Effect.flip(
        service.omoSubagentConsole({ threadId, subagentId, action: "send", message: "hello" }),
      );
    }).pipe(Effect.provide(layerTest));
    expect(error.message).toContain("Oh My Pi");
    expect(error.message).not.toContain("OmO");
  }),
);

function nativeHandoffFixture(input: {
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly runs?: ReadonlyArray<Record<string, unknown>>;
  readonly providerTurns?: ReadonlyArray<Record<string, unknown>>;
  readonly archivedAt?: unknown;
  readonly deletedAt?: unknown;
  readonly isLive?: boolean;
}) {
  const threadId = ThreadId.make("thread:native-handoff");
  const providerThreadId = ProviderThreadId.make("provider-thread:native-handoff");
  const providerSessionId = ProviderSessionId.make("provider-session:native-handoff");
  const providerInstanceId = ProviderInstanceId.make("ompHandoff");
  const driver = ProviderDriverKind.make("omp");
  const records = {
    thread: {
      id: threadId,
      deletedAt: input.deletedAt ?? null,
      archivedAt: input.archivedAt ?? null,
      activeProviderThreadId: providerThreadId,
    },
    providerThreads: [
      {
        id: providerThreadId,
        appThreadId: threadId,
        driver,
        providerInstanceId,
        providerSessionId,
      },
    ],
    runs: input.runs ?? [],
    providerTurns: input.providerTurns ?? [],
  };
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          recoveredQuestionPending: () => Effect.succeed(false),
          getThreadRecords: () =>
            Effect.succeed(records as unknown as OrchestrationV2ThreadProjection),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          get: () => Effect.succeedSome(input.runtime),
          isLive: () => Effect.succeed(input.isLive ?? false),
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(AgentScope, {
        ...AgentScope.defaultValue(),
        kill: () => Effect.succeed(false),
      }),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(layerReceiptsTest),
  );
  return { threadId, providerThreadId, providerSessionId, layerTest };
}

it.effect("native handoff releases the thread lock while the provider call is pending", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const providerSessionId = ProviderSessionId.make("provider-session:native-handoff");
    const runtime = {
      instanceId: ProviderInstanceId.make("ompHandoff"),
      providerSessionId,
      nativeHandoff: () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(gate)),
          Effect.as({ savedPath: "/tmp/handoff.json" }),
        ),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = nativeHandoffFixture({ runtime });
    const result = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const pending = yield* service
        .nativeHandoff({ threadId: fixture.threadId, local: true })
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const forced = yield* service
        .forceStopThread({ threadId: fixture.threadId })
        .pipe(Effect.timeoutOption("1 second"));
      expect(Option.isSome(forced)).toBe(true);
      expect(Option.getOrUndefined(forced)).toMatchObject({ outcome: "released" });
      yield* Deferred.succeed(gate, undefined);
      return yield* Fiber.join(pending);
    }).pipe(Effect.provide(fixture.layerTest));
    expect(result).toEqual({ savedPath: "/tmp/handoff.json" });
  }),
);

it.effect.each(["queued", "preparing", "starting", "running", "waiting"] as const)(
  "native handoff rejects a model handoff while the thread is %s",
  (status) =>
    Effect.gen(function* () {
      const calls: Array<unknown> = [];
      const runtime = {
        instanceId: ProviderInstanceId.make("ompHandoff"),
        providerSessionId: ProviderSessionId.make("provider-session:native-handoff"),
        nativeHandoff: (input: unknown) =>
          Effect.sync(() => {
            calls.push(input);
            return { savedPath: "/tmp/handoff.json" };
          }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const fixture = nativeHandoffFixture({
        runtime,
        runs: [{ id: RunId.make("run:native-handoff"), ordinal: 1, status }],
      });
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* Effect.result(service.nativeHandoff({ threadId: fixture.threadId }));
      }).pipe(Effect.provide(fixture.layerTest));
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "OrchestrationV2NativeHandoffError",
          message: expect.stringContaining("Wait for the current turn to finish"),
        },
      });
      expect(calls).toEqual([]);
    }),
);

it.effect("native handoff allows a local brief while a turn is active", () =>
  Effect.gen(function* () {
    const calls: Array<unknown> = [];
    const runtime = {
      instanceId: ProviderInstanceId.make("ompHandoff"),
      providerSessionId: ProviderSessionId.make("provider-session:native-handoff"),
      nativeHandoff: (input: unknown) =>
        Effect.sync(() => {
          calls.push(input);
          return { savedPath: "/tmp/handoff.json" };
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = nativeHandoffFixture({
      runtime,
      runs: [{ id: RunId.make("run:native-handoff"), ordinal: 1, status: "running" }],
      providerTurns: [{ id: "turn", status: "running" }],
    });
    const result = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* service.nativeHandoff({ threadId: fixture.threadId, local: true });
    }).pipe(Effect.provide(fixture.layerTest));
    expect(result).toEqual({ savedPath: "/tmp/handoff.json" });
    expect(calls).toMatchObject([{ local: true }]);
  }),
);

it.effect("native handoff rejects a second concurrent handoff for the same session", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    let calls = 0;
    const runtime = {
      instanceId: ProviderInstanceId.make("ompHandoff"),
      providerSessionId: ProviderSessionId.make("provider-session:native-handoff"),
      nativeHandoff: () =>
        Effect.gen(function* () {
          calls++;
          if (calls === 1) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(gate);
          }
          return { savedPath: "/tmp/handoff.json" };
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = nativeHandoffFixture({ runtime });
    const results = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const first = yield* service
        .nativeHandoff({ threadId: fixture.threadId, local: true })
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const second = yield* service
        .nativeHandoff({ threadId: fixture.threadId, local: true })
        .pipe(Effect.result, Effect.timeoutOption("1 second"));
      expect(Option.isSome(second)).toBe(true);
      expect(Option.getOrUndefined(second)).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "OrchestrationV2NativeHandoffError",
          message: expect.stringContaining("already running"),
        },
      });
      yield* Deferred.succeed(gate, undefined);
      const firstResult = yield* Fiber.join(first);
      const third = yield* service.nativeHandoff({ threadId: fixture.threadId, local: true });
      return { firstResult, third };
    }).pipe(Effect.provide(fixture.layerTest));
    expect(results).toEqual({
      firstResult: { savedPath: "/tmp/handoff.json" },
      third: { savedPath: "/tmp/handoff.json" },
    });
    expect(calls).toBe(2);
  }),
);

it.effect("native handoff releases its session guard when the provider call times out", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    let calls = 0;
    const runtime = {
      instanceId: ProviderInstanceId.make("ompHandoff"),
      providerSessionId: ProviderSessionId.make("provider-session:native-handoff"),
      nativeHandoff: () =>
        Effect.gen(function* () {
          calls++;
          if (calls === 1) {
            yield* Deferred.succeed(started, undefined);
            return yield* Effect.never;
          }
          return { savedPath: "/tmp/handoff.json" };
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const fixture = nativeHandoffFixture({ runtime });
    const result = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const pending = yield* service
        .nativeHandoff({ threadId: fixture.threadId, local: true })
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust("2 minutes");
      const settled = yield* Fiber.await(pending);
      expect(settled._tag).toBe("Failure");
      return yield* service.nativeHandoff({ threadId: fixture.threadId, local: true });
    }).pipe(Effect.provide(fixture.layerTest));
    expect(result).toEqual({ savedPath: "/tmp/handoff.json" });
    expect(calls).toBe(2);
  }),
);
