import * as Scheduler from "../scheduling/Scheduler.ts";
import * as NodeUtil from "node:util";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ModelServiceId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  reportedScheduledRunStatus,
  ScheduledTaskError,
  ScheduledTaskId,
  type OrchestrationV2ThreadShell,
  type ScheduledTaskUpsertInput,
  SecretRef,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { modelServiceReadableId } from "@t3tools/shared/modelServices";
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";

const isScheduledTaskError = Schema.is(ScheduledTaskError);

it.effect("checks a task's destination thread only when the destination changes", () =>
  Effect.gen(function* () {
    const project = ProjectId.make("project:test");
    const otherProject = ProjectId.make("project:other");
    const destination = ThreadId.make("thread:destination");
    const archivedAt = "2026-11-05T00:00:00.000Z";
    const shells = yield* Ref.make<ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>>(
      new Map([
        [destination, threadShell(project)],
        [ThreadId.make("thread:archived"), threadShell(project, { archivedAt })],
        [ThreadId.make("thread:deleted"), threadShell(project, { deletedAt: archivedAt })],
        [ThreadId.make("thread:other-project"), threadShell(otherProject)],
      ]),
    );
    const consumed = yield* Ref.make(0);
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (threadId) =>
              Ref.get(shells).pipe(Effect.map((all) => all.get(threadId) ?? null)),
          }),
          Layer.mock(SecretRequests.SecretRequests)({
            consume: () => Ref.update(consumed, (count) => count + 1).pipe(Effect.as("secret")),
          }),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const id = ScheduledTaskId.make("task:destination");
      const save = (
        threadId: ThreadId,
        schedule: ScheduledTaskUpsertInput["schedule"] = { type: "interval", everyMs: 60_000 },
      ) =>
        service.upsert({
          id,
          title: "Follow up",
          prompt: "Check progress",
          enabled: true,
          schedule,
          projectId: project,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });

      for (const [threadId, message] of [
        ["thread:missing", "That thread no longer exists."],
        ["thread:deleted", "That thread no longer exists."],
        ["thread:archived", "That thread is archived. Unarchive it or pick another destination."],
        ["thread:other-project", "That thread belongs to a different project."],
      ] as const) {
        const refused = yield* save(ThreadId.make(threadId)).pipe(Effect.flip);
        assert.equal(refused.message, message);
      }
      assert.lengthOf((yield* service.list()).tasks, 0);

      yield* save(ThreadId.make("thread:missing"), {
        type: "webhook",
        signature: {
          header: "x-signature",
          encoding: "hex",
          prefix: "",
          secretRef: SecretRef.make("secret-ref:00000000000000000000000000000001"),
        },
      }).pipe(Effect.flip);
      assert.equal(yield* Ref.get(consumed), 0);

      yield* save(destination);
      const movedDestination = ThreadId.make("thread:moved-destination");
      yield* Ref.update(shells, (all) => new Map(all).set(movedDestination, threadShell(project)));
      const moved = (yield* save(movedDestination)).task;
      assert.equal(moved.threadId, movedDestination);
      assert.equal(moved.threadMode, "continue");
      assert.equal(moved.runCount, 0);
      assert.deepEqual(moved.schedule, { type: "interval", everyMs: 60_000 });
      const unbound = yield* service.upsert({ ...moved, threadId: null, threadMode: "new_thread" });
      assert.isNull(unbound.task.threadId);
      assert.equal(unbound.task.threadMode, "new_thread");
      yield* save(destination);
      yield* Ref.update(shells, (all) =>
        new Map(all).set(destination, threadShell(project, { archivedAt })),
      );
      assert.equal((yield* save(destination)).task.threadId, destination);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const threadShell = (
  projectId: ProjectId,
  state: { archivedAt?: string | null; deletedAt?: string | null } = {},
): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(ThreadId.make("thread:fixture")),
  projectId,
  archivedAt: state.archivedAt == null ? null : DateTime.makeUnsafe(state.archivedAt),
  deletedAt: state.deletedAt == null ? null : DateTime.makeUnsafe(state.deletedAt),
});

const insertRow = (
  sql: SqlClient.SqlClient,
  row: {
    id: string | null;
    next: string | null;
    enabled: number;
    status: string;
    scheduleJson?: string;
    prompt?: string;
  },
  now: string,
) =>
  sql`INSERT INTO scheduled_tasks ${sql.insert({
    task_id: row.id,
    title: "task",
    prompt: row.prompt ?? "Run task",
    enabled: row.enabled,
    schedule_json: row.scheduleJson ?? '{"type":"interval","everyMs":60000}',
    project_id: "project:test",
    thread_id: null,
    workspace_strategy_json: '{"type":"root"}',
    model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_by: "user",
    creation_source: "web",
    created_at: now,
    updated_at: now,
    next_run_at: row.next,
    last_run_at: null,
    last_run_status: row.status,
    last_run_error: null,
    run_count: 0,
  })}`;

it.effect("a concurrent toggle and unbind during a task edit are kept", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const project = ProjectId.make("project:test");
    const destination = ThreadId.make("thread:destination");
    const now = "2026-09-09T12:00:00.000Z";
    yield* insertRow(sql, { id: "task:race", next: now, enabled: 1, status: "never" }, now);
    yield* sql`
      UPDATE scheduled_tasks SET thread_id = ${destination}, thread_mode = 'continue'
      WHERE task_id = 'task:race'
    `;
    yield* TestClock.setTime(Date.parse(now));
    const blockNext = yield* Ref.make(false);
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: () => Effect.succeed(threadShell(project)),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
          Layer.succeed(
            ScheduledTaskService.ScheduledTaskWebhookOrigin,
            Effect.gen(function* () {
              if (yield* Ref.getAndSet(blockNext, false)) {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(release);
              }
              return { baseUrl: null };
            }),
          ),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* Ref.set(blockNext, true);
      const saving = yield* Effect.forkChild(
        service.upsert({
          id: ScheduledTaskId.make("task:race"),
          title: "edited",
          prompt: "Run task",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: project,
          threadId: destination,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      yield* Deferred.await(entered);
      yield* sql`
        UPDATE scheduled_tasks SET enabled = 0, next_run_at = NULL, thread_id = NULL
        WHERE task_id = 'task:race'
      `;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(saving);
      const [row] = yield* sql<{
        enabled: number;
        thread_id: string | null;
        title: string;
        next_run_at: string | null;
      }>`SELECT enabled, thread_id, title, next_run_at FROM scheduled_tasks WHERE task_id = 'task:race'`;
      assert.deepStrictEqual(row, {
        enabled: 0,
        thread_id: null,
        title: "edited",
        next_run_at: null,
      });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("loads only due tasks and skips corrupt due rows without decoding settled tasks", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-09-09T12:00:00.000Z";
    const secret = "PROMPT-SECRET-DO-NOT-LOG";
    const credential = "CREDENTIAL-SECRET-DO-NOT-LOG";
    for (const row of [
      { id: "due-now", next: now, enabled: 1, status: "never" },
      { id: "", next: now, enabled: 1, status: "never" },
      { id: "   ", next: now, enabled: 1, status: "never" },
      { id: null, next: now, enabled: 1, status: "never" },
      {
        id: "due-earlier",
        next: "2026-09-09T11:00:00.000Z",
        enabled: 1,
        status: "failed",
      },
      { id: "due-bad-date", next: "", enabled: 1, status: "never" },
      {
        id: "due-corrupt",
        next: now,
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      {
        id: "due-cred",
        next: now,
        enabled: 1,
        status: "never",
        scheduleJson: `{"type":"interval","everyMs":"${credential}"}`,
      },
      { id: "disabled", next: now, enabled: 0, status: "never", scheduleJson: "broken" },
      {
        id: "future-expanded-year",
        next: "+010000-01-01T00:00:00.000Z",
        enabled: 1,
        status: "never",
        scheduleJson: '{"type":"interval","everyMs":251613345600000}',
      },
      {
        id: "future",
        next: "2026-09-09T12:00:00.001Z",
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      {
        id: "unscheduled",
        next: null,
        enabled: 1,
        status: "never",
        scheduleJson: "broken",
      },
      { id: "running", next: now, enabled: 1, status: "running", scheduleJson: "broken" },
    ]) {
      yield* insertRow(sql, { ...row, prompt: secret }, now);
    }
    const warnings: unknown[] = [];
    const tasks = yield* ScheduledTaskService.listDueTasks(DateTime.makeUnsafe(now)).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            warnings.push(message);
          }),
        ]),
      ),
    );
    assert.deepEqual(
      tasks.map((task) => task.id),
      ["due-earlier", "due-now"],
    );
    assert.equal(warnings.length, 6);
    const annotations = warnings.map(
      (warning) => (warning as ReadonlyArray<unknown>)[1] as Record<string, unknown>,
    );
    assert.deepEqual(
      annotations.map((annotation) => annotation.taskId),
      ["due-bad-date", null, "", "   ", "due-corrupt", "due-cred"],
    );
    const causes = annotations.map((annotation) => annotation.cause);
    assert.deepEqual(
      causes.map((cause) => (isScheduledTaskError(cause) ? cause.taskId : undefined)),
      [undefined, undefined, undefined, undefined, "due-corrupt", "due-cred"],
    );
    for (const cause of causes) {
      if (cause !== undefined) assert.isTrue(isScheduledTaskError(cause));
    }
    const rendered = NodeUtil.inspect(annotations, { depth: null });
    assert.isFalse(rendered.includes(secret));
    assert.isFalse(rendered.includes(credential));
    const running = yield* sql<{
      last_run_status: string;
    }>`SELECT last_run_status FROM scheduled_tasks WHERE task_id = 'running'`;
    assert.equal(running[0]?.last_run_status, "running");
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "releases interrupted runs on startup and still executes due tasks, skipping corrupt rows",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-09-09T12:00:00.000Z";
      const hugeInterval = '{"type":"interval","everyMs":9000000000000000}';
      for (const row of [
        { id: "stuck-valid", next: now, status: "running" },
        { id: "stuck-corrupt", next: now, status: "running", scheduleJson: "broken" },
        { id: "stuck-huge", next: now, status: "running", scheduleJson: hugeInterval },
        { id: null, next: now, status: "running" },
        { id: "due-bad-date", next: "", status: "never" },
        { id: "due-healthy", next: now, status: "never" },
        { id: "due-huge", next: now, status: "never", scheduleJson: hugeInterval },
        { id: "due-second", next: now, status: "never" },
        { id: "due-third", next: now, status: "never" },
      ]) {
        yield* insertRow(sql, { ...row, enabled: 1 }, now);
      }

      yield* TestClock.setTime(Date.parse(now) + 1_000);
      const dispatched = yield* Ref.make(0);
      const lastDispatched = yield* Deferred.make<void>();
      const releaseLast = yield* Deferred.make<void>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            Layer.provideMerge(
              ScheduledTaskService.layer,
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: () =>
                    Ref.updateAndGet(dispatched, (n) => n + 1).pipe(
                      Effect.andThen((n) =>
                        n === 4
                          ? Deferred.succeed(lastDispatched, undefined).pipe(
                              Effect.andThen(Deferred.await(releaseLast)),
                            )
                          : Effect.void,
                      ),
                      Effect.andThen(Effect.die(new Error("test launch failure"))),
                    ),
                }),
                Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                  namedProjectsRoot: "/projects",
                  isScratchProject: () => Effect.succeed(false),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                Layer.mock(SecretRequests.SecretRequests)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          );
          // The poll delays before its first pass; advance the frozen clock once.
          yield* TestClock.adjust("6 seconds");
          yield* Deferred.await(lastDispatched);
          const inflight = yield* sql<{
            last_run_status: string;
          }>`SELECT last_run_status FROM scheduled_tasks WHERE task_id = 'due-third'`;
          assert.equal(inflight[0]?.last_run_status, "running");
          yield* Deferred.succeed(releaseLast, undefined);
        }),
      );

      const rows = yield* sql<{
        task_id: string | null;
        last_run_status: string;
        last_run_error: string | null;
        next_run_at: string | null;
        run_count: number;
      }>`SELECT task_id, last_run_status, last_run_error, next_run_at, run_count
       FROM scheduled_tasks ORDER BY task_id`;
      const byId = new Map(rows.map((row) => [row.task_id, row]));
      assert.equal(rows.length, 9);
      assert.equal(byId.get("stuck-valid")?.last_run_status, "failed");
      assert.isNotNull(byId.get("stuck-valid")?.next_run_at);
      assert.equal(byId.get("stuck-corrupt")?.last_run_status, "failed");
      assert.equal(byId.get(null)?.last_run_status, "failed");
      const stuckHuge = byId.get("stuck-huge");
      assert.equal(stuckHuge?.last_run_status, "failed");
      assert.isNull(stuckHuge?.next_run_at);
      for (const id of ["stuck-valid", "stuck-corrupt", "stuck-huge", null]) {
        const row = byId.get(id);
        assert.equal(row?.last_run_error, "Run was interrupted by a server restart.");
        assert.equal(row?.run_count, 1);
      }
      for (const id of ["due-healthy", "due-huge", "due-second"]) {
        const row = byId.get(id);
        assert.equal(row?.last_run_status, "failed");
        assert.isTrue(row?.last_run_error?.includes("test launch failure") === true);
        assert.equal(row?.run_count, 1);
      }
      assert.isNull(byId.get("due-huge")?.next_run_at);
      assert.equal(byId.get("due-bad-date")?.last_run_status, "never");
      assert.equal(byId.get("due-bad-date")?.run_count, 0);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const restartAfterInterruptedRun = (
  accepted: boolean,
  schedule: "once" | "interval" = "once",
  savedNext?: string,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const runAt = "2026-09-09T12:00:00.000Z";
    const startedAt = "2026-09-09T12:00:01.000Z";
    yield* insertRow(
      sql,
      {
        id: "once-interrupted",
        next: savedNext ?? runAt,
        enabled: 1,
        status: "running",
        scheduleJson:
          schedule === "once"
            ? `{"type":"once","runAt":"${runAt}"}`
            : '{"type":"interval","everyMs":3600000}',
      },
      runAt,
    );
    yield* sql`UPDATE scheduled_tasks SET last_run_at = ${startedAt} WHERE task_id = 'once-interrupted'`;
    if (accepted) {
      yield* sql`
        INSERT INTO orchestration_command_receipts
          (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
        VALUES (${`scheduled-task:once-interrupted:${Date.parse(startedAt)}:scheduled`}, 'thread',
          'thread:once', 'thread.launch', ${startedAt}, 1, 'accepted', NULL)
      `;
    }

    yield* TestClock.setTime(Date.parse(startedAt) + 60_000);
    const launches = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          Layer.provideMerge(
            ScheduledTaskService.layer,
            Layer.mergeAll(
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                launch: (input) =>
                  Ref.update(launches, (all) => [...all, input.initialMessage?.text ?? ""]).pipe(
                    Effect.as({
                      threadId: ThreadId.make("thread:once"),
                      resumed: false,
                    } as never),
                  ),
              }),
              Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                namedProjectsRoot: "/projects",
                isScratchProject: () => Effect.succeed(false),
              }),
              Layer.mock(ThreadManagementService.ThreadManagementService)({}),
              Layer.mock(SecretRequests.SecretRequests)({}),
              NodeCrypto.layer,
              Scheduler.layer,
            ),
          ),
        );
        yield* TestClock.adjust("6 seconds");
      }),
    );

    const [row] = yield* sql<{
      last_run_status: string;
      next_run_at: string | null;
    }>`SELECT last_run_status, next_run_at FROM scheduled_tasks WHERE task_id = 'once-interrupted'`;
    return { launches: yield* Ref.get(launches), row };
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

it.effect("a one-time run a restart interrupted before dispatch still sends its prompt", () =>
  Effect.gen(function* () {
    const { launches, row } = yield* restartAfterInterruptedRun(false);
    assert.deepEqual(launches, ["Run task"]);
    assert.notEqual(row?.last_run_status, "failed");
  }),
);

it.effect("a one-time run a restart interrupted after dispatch is not sent again", () =>
  Effect.gen(function* () {
    const { launches, row } = yield* restartAfterInterruptedRun(true);
    assert.deepEqual(launches, []);
    assert.equal(row?.next_run_at, null);
  }),
);

it.effect("an interval run a restart interrupted before dispatch still sends its prompt", () =>
  Effect.gen(function* () {
    const { launches, row } = yield* restartAfterInterruptedRun(false, "interval");
    assert.deepEqual(launches, ["Run task"]);
    assert.notEqual(row?.last_run_status, "failed");
  }),
);

it.effect("a restart does not resend an interval run with an accepted receipt", () =>
  Effect.gen(function* () {
    const { launches, row } = yield* restartAfterInterruptedRun(true, "interval");
    assert.deepEqual(launches, []);
    // The next run stays on the hourly cadence of the slot that was due.
    assert.equal(row?.next_run_at, "2026-09-09T13:00:00.000Z");

    const saved = "2026-09-09T13:00:30.000Z";
    const edited = yield* restartAfterInterruptedRun(true, "interval", saved);
    assert.deepEqual(edited.launches, []);
    assert.equal(edited.row?.next_run_at, saved);
  }),
);

it.effect("a restart after a continue task's first launch was accepted keeps its thread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-09-09T12:00:00.000Z";
    const taskId = "continue-stopped";
    const first = ThreadId.make("thread:continue-first");
    yield* insertRow(
      sql,
      { id: taskId, next: "2026-09-09T13:00:00.000Z", enabled: 1, status: "running" },
      now,
    );
    yield* sql`
      UPDATE scheduled_tasks
      SET thread_mode = 'continue', last_run_at = ${now}, updated_at = ${now},
        last_run_webhook_delivery_id = NULL
      WHERE task_id = ${taskId}
    `;
    yield* sql`
      INSERT INTO orchestration_command_receipts
        (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence,
          status, error)
      VALUES (${`scheduled-task:${taskId}:${Date.parse(now)}:scheduled`}, 'thread', ${first},
        'thread.create', ${now}, 1, 'accepted', NULL)
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (
        ${first}, 'project:test', 'task', 'codex', 'full-access', 'default', ${now}, ${now}, '{}'
      )
    `;
    yield* TestClock.setTime(Date.parse(now) + 6_000);
    const launches = yield* Ref.make(0);
    yield* Effect.scoped(
      Layer.build(
        Layer.provideMerge(
          ScheduledTaskService.layer,
          Layer.mergeAll(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              launch: () =>
                Ref.update(launches, (n) => n + 1).pipe(
                  Effect.as({
                    threadId: ThreadId.make("thread:second"),
                    resumed: false,
                  } as never),
                ),
            }),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            Layer.mock(SecretRequests.SecretRequests)({}),
            NodeCrypto.layer,
            Scheduler.layer,
          ),
        ),
      ),
    );
    const [row] = yield* sql<{
      thread_id: string | null;
      last_run_status: string;
    }>`SELECT thread_id, last_run_status FROM scheduled_tasks WHERE task_id = ${taskId}`;
    assert.equal(row?.thread_id, first);
    assert.equal(row?.last_run_status, "failed");
    assert.equal(yield* Ref.get(launches), 0);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a server stop before a one-time run is dispatched still sends it after restart", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const runAt = "2026-09-09T12:00:00.000Z";
    yield* insertRow(
      sql,
      {
        id: "once-stopped",
        next: runAt,
        enabled: 1,
        status: "never",
        scheduleJson: `{"type":"once","runAt":"${runAt}"}`,
      },
      runAt,
    );
    yield* TestClock.setTime(Date.parse(runAt));
    const dispatching = yield* Deferred.make<void>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          Layer.provideMerge(
            ScheduledTaskService.layer,
            Layer.mergeAll(
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                launch: () =>
                  Deferred.succeed(dispatching, undefined).pipe(Effect.andThen(Effect.never)),
              }),
              Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                namedProjectsRoot: "/projects",
                isScratchProject: () => Effect.succeed(false),
              }),
              Layer.mock(ThreadManagementService.ThreadManagementService)({}),
              Layer.mock(SecretRequests.SecretRequests)({}),
              NodeCrypto.layer,
              Scheduler.layer,
            ),
          ),
        );
        yield* TestClock.adjust("6 seconds");
        yield* Deferred.await(dispatching);
      }),
    );

    const launches = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          Layer.provideMerge(
            ScheduledTaskService.layer,
            Layer.mergeAll(
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                launch: (input) =>
                  Ref.update(launches, (all) => [...all, input.initialMessage?.text ?? ""]).pipe(
                    Effect.as({
                      threadId: ThreadId.make("thread:once-stopped"),
                      resumed: false,
                    } as never),
                  ),
              }),
              Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                namedProjectsRoot: "/projects",
                isScratchProject: () => Effect.succeed(false),
              }),
              Layer.mock(ThreadManagementService.ThreadManagementService)({}),
              Layer.mock(SecretRequests.SecretRequests)({}),
              NodeCrypto.layer,
              Scheduler.layer,
            ),
          ),
        );
        yield* TestClock.adjust("6 seconds");
      }),
    );
    assert.deepEqual(yield* Ref.get(launches), ["Run task"]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "treats a next_run_at corrupted before the dispatch re-read as not due instead of defecting the poll",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-09-09T12:00:00.000Z";
      for (const row of [
        { id: "run-a", next: now, status: "never" },
        { id: "run-b-victim", next: now, status: "never" },
        { id: "run-c", next: now, status: "never" },
        { id: "run-d", next: now, status: "never" },
      ]) {
        yield* insertRow(sql, { ...row, enabled: 1 }, now);
      }
      yield* TestClock.setTime(Date.parse(now) + 1_000);
      const dispatched = yield* Ref.make(0);
      const lastDispatched = yield* Deferred.make<void>();
      const releaseLast = yield* Deferred.make<void>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            Layer.provideMerge(
              ScheduledTaskService.layer,
              Layer.mergeAll(
                Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                  launch: () =>
                    Ref.updateAndGet(dispatched, (n) => n + 1).pipe(
                      Effect.andThen((n) =>
                        n === 1
                          ? sql`UPDATE scheduled_tasks
                                SET next_run_at = ''
                                WHERE task_id = 'run-b-victim'`.pipe(Effect.asVoid, Effect.orDie)
                          : n === 3
                            ? Deferred.succeed(lastDispatched, undefined).pipe(
                                Effect.andThen(Deferred.await(releaseLast)),
                              )
                            : Effect.void,
                      ),
                      Effect.andThen(Effect.die(new Error("test launch failure"))),
                    ),
                }),
                Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                  namedProjectsRoot: "/projects",
                  isScratchProject: () => Effect.succeed(false),
                }),
                Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                Layer.mock(SecretRequests.SecretRequests)({}),
                NodeCrypto.layer,
                Scheduler.layer,
              ),
            ),
          );
          yield* TestClock.adjust("6 seconds");
          yield* Deferred.await(lastDispatched);
          assert.equal(yield* Ref.get(dispatched), 3);
          const rows = yield* sql<{
            task_id: string;
            last_run_status: string;
            next_run_at: string | null;
            run_count: number;
          }>`SELECT task_id, last_run_status, next_run_at, run_count
             FROM scheduled_tasks ORDER BY task_id`;
          const byId = new Map(rows.map((row) => [row.task_id, row]));
          const victim = byId.get("run-b-victim");
          assert.equal(victim?.last_run_status, "never");
          assert.equal(victim?.run_count, 0);
          assert.equal(victim?.next_run_at, "");
          for (const id of ["run-a", "run-c"]) {
            const row = byId.get(id);
            assert.equal(row?.last_run_status, "failed");
            assert.equal(row?.run_count, 1);
          }
          yield* Deferred.succeed(releaseLast, undefined);
        }),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("thread cleanup notifies subscribers and a finishing run cannot recreate the task", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const subscribed = yield* Deferred.make<void>();
    const running = yield* Deferred.make<void>();
    const removed = yield* Deferred.make<void>();
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(Effect.die("test dispatch failure")),
              ),
            getThreadShell: () => Effect.succeed(threadShell(ProjectId.make("project:test"))),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const threadId = ThreadId.make("thread:deleted-during-run");
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:deleted-during-run"),
        title: "Check orchestration",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      yield* service.subscribeList().pipe(
        Stream.runForEach(({ tasks }) => {
          const current = tasks.find((candidate) => candidate.id === task.id);
          if (current === undefined) return Deferred.succeed(removed, undefined);
          return current.lastRunStatus === "running"
            ? Deferred.succeed(running, undefined)
            : Deferred.succeed(subscribed, undefined);
        }),
        Effect.forkChild,
      );
      yield* Deferred.await(subscribed);
      const run = yield* service.runNow({ id: task.id }).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Deferred.await(running);
      yield* service.deleteForThread(threadId);
      yield* Deferred.await(removed);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(run);
      assert.lengthOf((yield* service.list()).tasks, 0);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("deleting the thread a run opened ends that run and keeps the task", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-09-09T12:00:00.000Z";
    const threadId = ThreadId.make("thread:opened-by-run");
    const messageId = MessageId.make("message:opened-by-run");
    yield* insertRow(sql, { id: "task:opens-thread", next: now, enabled: 1, status: "never" }, now);
    yield* sql`UPDATE scheduled_tasks
      SET thread_mode = 'new_thread', last_run_status = 'succeeded', last_run_at = ${now},
        pending_outcome_thread_id = ${threadId}, pending_outcome_message_id = ${messageId}
      WHERE task_id = 'task:opens-thread'`;
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      assert.equal(reportedScheduledRunStatus((yield* service.list()).tasks[0]!), "running");
      yield* service.deleteForThread(threadId);
      const [kept] = (yield* service.list()).tasks;
      assert.equal(kept?.id, ScheduledTaskId.make("task:opens-thread"));
      assert.equal(reportedScheduledRunStatus(kept!), "failed");
      assert.equal(kept?.lastRunInProgress, undefined);
      assert.equal(kept?.lastRunError, "The run was cancelled.");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("deleting the thread clears an armed one-time preparation retry slot", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-09-09T12:00:00.000Z";
    const runAt = "2026-09-09T11:59:00.000Z";
    const retryAt = "2026-09-09T12:01:00.000Z";
    const threadId = ThreadId.make("thread:armed-retry");
    const messageId = MessageId.make("message:armed-retry");
    yield* insertRow(
      sql,
      {
        id: "task:armed-retry",
        next: retryAt,
        enabled: 1,
        status: "failed",
        scheduleJson: `{"type":"once","runAt":"${runAt}"}`,
      },
      now,
    );
    yield* sql`UPDATE scheduled_tasks
      SET last_run_at = ${now}, pending_outcome_thread_id = ${threadId},
        pending_outcome_message_id = ${messageId}
      WHERE task_id = 'task:armed-retry'`;
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.deleteForThread(threadId);
      const [kept] = (yield* service.list()).tasks;
      assert.equal(kept?.id, ScheduledTaskId.make("task:armed-retry"));
      assert.isNull(kept?.nextRunAt);
      assert.equal(kept?.lastRunStatus, "failed");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { status: "completed", expectedStatus: "succeeded", error: null },
  { status: "completed", expectedStatus: "succeeded", error: null, held: true },
  { status: "cancelled", expectedStatus: "succeeded", error: null, held: true, joinedRun: "run:1" },
  { status: "failed", expectedStatus: "failed", error: "Weekly usage limit reached" },
  { status: "failed", expectedStatus: "failed", error: "Weekly usage limit reached", held: true },
  { status: "interrupted", expectedStatus: "failed", error: "The run was stopped." },
  { status: "cancelled", expectedStatus: "failed", error: "The run was cancelled." },
] as const)("an accepted run that ends $status (held: $held) records its outcome", (outcome) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:test");
    const ended = yield* Deferred.make<void>();
    const sent = yield* Ref.make("");
    const run = {
      id: "joinedRun" in outcome ? outcome.joinedRun : "run:2",
      status: "joinedRun" in outcome ? "completed" : outcome.status,
      rootNodeId: "node:root",
    };
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: (input) => Ref.set(sent, input.messageId).pipe(Effect.as({} as never)),
            getThreadShell: () => Effect.succeed(threadShell(projectId)),
            getThreadEventSequence: () => Effect.succeed(0),
            streamStoredEventsFrom: () => Stream.never,
            getProjectThreadRecords: () =>
              Effect.map(
                Ref.get(sent),
                (userMessageId) =>
                  ({
                    runs: [{ ...run, userMessageId }],
                    messages: [
                      {
                        id: userMessageId,
                        runId: "joinedRun" in outcome ? outcome.joinedRun : "run:2",
                      },
                    ],
                    turnItems: [
                      {
                        type: "error",
                        status: "failed",
                        runId: "run:2",
                        nodeId: "node:root",
                        failure: { message: "Weekly usage limit reached" },
                      },
                    ],
                  }) as never,
              ),
            waitForThread: (input) =>
              Deferred.await(ended).pipe(
                Effect.as({
                  threadId: input.threadId,
                  run: { ...run, id: input.runId, userMessageId: "" },
                  timedOut: false,
                } as never),
              ),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:quota"),
        title: "Quota bookkeeping",
        prompt: "Update the notes",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        threadId: ThreadId.make("thread:quota"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      yield* service.runNow({ id: task.id });
      assert.isTrue((yield* service.list()).tasks[0]?.lastRunInProgress);
      if ("held" in outcome) {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
            INSERT INTO orchestration_v2_projection_runs
              (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
            VALUES ('run:held', 'thread:quota', 1, 'codex', 'queued', ${task.createdAt}, '{"queueHeld":true}')
          `;
        yield* sql`
            INSERT INTO orchestration_v2_projection_messages
              (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
            VALUES ('message:held', 'thread:quota', 'run:held', 'user', 0,
              ${task.createdAt}, ${task.createdAt}, json_object('scheduledTaskId', ${task.id}))
          `;
        yield* TestClock.adjust("65 seconds");
        const [skipped] = (yield* service.list()).tasks;
        assert.equal(skipped?.lastRunStatus, "failed");
        assert.match(skipped?.lastRunError ?? "", /previous occurrence is held/);
        assert.equal(skipped?.runCount, 1);
      }
      const recordedOutcome = yield* service.subscribeList().pipe(
        Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
        Stream.filter(
          (current) =>
            current?.lastRunStatus === outcome.expectedStatus &&
            current.lastRunError === outcome.error &&
            current.lastRunInProgress !== true,
        ),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* Deferred.succeed(ended, undefined);
      const recorded = Option.getOrUndefined(
        yield* TestClock.withLive(Fiber.join(recordedOutcome).pipe(Effect.timeout("2 seconds"))),
      );
      assert.equal(recorded?.lastRunStatus, outcome.expectedStatus);
      assert.equal(recorded?.lastRunError, outcome.error);
      assert.equal(recorded?.runCount, 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "follows a usage-limit continuation after a cancelled unsent retry and clears the failure",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:usage-limit-continuation");
      const threadId = ThreadId.make("thread:usage-limit-continuation");
      const sent = yield* Ref.make("");
      const continued = yield* Ref.make(false);
      const rootNodeId = "node:root";
      const endedAt = DateTime.makeUnsafe("2026-11-01T07:00:00.000Z");
      const runs = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([
        {
          id: "run:2",
          status: "failed",
          rootNodeId,
          ordinal: 1,
          userMessageId: "",
          startedAt: endedAt,
          requestedAt: endedAt,
          completedAt: endedAt,
        },
        {
          id: "run:3",
          status: "cancelled",
          rootNodeId,
          ordinal: 2,
          userMessageId: "message:cancelled-retry",
          startedAt: null,
          requestedAt: endedAt,
          completedAt: endedAt,
          usageLimitContinuationOfRunId: "run:2",
        },
      ]);
      const errorItem = (runId: string) => ({
        type: "error",
        status: "failed",
        runId,
        nodeId: rootNodeId,
        failure: {
          class: "usage_limit",
          message: "Weekly usage limit reached",
          code: null,
          retryable: null,
        },
      });
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              sendToThread: (input) => Ref.set(sent, input.messageId).pipe(Effect.as({} as never)),
              getThreadShell: () => Effect.succeed(threadShell(projectId)),
              getThreadEventSequence: () => Effect.succeed(0),
              streamStoredEventsFrom: (input) =>
                input?.eventType !== undefined
                  ? Stream.never
                  : Stream.fromEffect(
                      Effect.gen(function* () {
                        const messageId = yield* Ref.get(sent);
                        const current = yield* Ref.get(runs);
                        yield* Ref.set(continued, true);
                        yield* Ref.set(runs, [
                          ...current,
                          {
                            id: "run:4",
                            status: "completed",
                            rootNodeId,
                            ordinal: 3,
                            userMessageId: "message:continuation",
                            startedAt: endedAt,
                            requestedAt: endedAt,
                            completedAt: endedAt,
                            usageLimitContinuationOfRunId: "run:2",
                          },
                        ]);
                        return {
                          event: {
                            type: "run.created",
                            payload: { id: "run:4", userMessageId: messageId },
                          },
                        } as never;
                      }),
                    ),
              getProjectThreadRecords: (_thread, _fields, filter) =>
                Effect.gen(function* () {
                  const messageId = yield* Ref.get(sent);
                  const current = yield* Ref.get(runs).pipe(
                    Effect.map((all) =>
                      all.map((run) =>
                        run.id === "run:2" ? { ...run, userMessageId: messageId } : run,
                      ),
                    ),
                  );
                  const requestedRunIds =
                    filter?.runIds ??
                    (filter?.turnItemRunId === undefined ? undefined : [filter.turnItemRunId]);
                  const selected =
                    requestedRunIds === undefined
                      ? current
                      : current.filter((run) => requestedRunIds.includes(run.id as never));
                  const turnItemTypes = filter?.turnItemTypes;
                  return {
                    runs: selected,
                    messages: [{ id: messageId, runId: "run:2" }],
                    turnItems:
                      turnItemTypes?.includes("error") === true
                        ? selected
                            .filter((run) => run.status === "failed")
                            .map((run) => errorItem(run.id as string))
                        : [],
                  } as never;
                }),
              waitForThread: (input) =>
                Effect.gen(function* () {
                  const current = yield* Ref.get(runs);
                  const run = current.find((candidate) => candidate.id === input.runId);
                  return {
                    threadId: input.threadId,
                    run: run ?? null,
                    timedOut: false,
                  } as never;
                }),
            }),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            NodeCrypto.layer,
            Scheduler.layer,
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert({
          id: ScheduledTaskId.make("task:usage-limit-continuation"),
          title: "Usage limit continuation",
          prompt: "Update the notes",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        const recordedOutcome = yield* service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
          Stream.filter(
            (current) =>
              current?.lastRunStatus === "succeeded" &&
              current.lastRunError === null &&
              current.lastRunInProgress !== true,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* service.runNow({ id: task.id });
        const recorded = Option.getOrUndefined(
          yield* TestClock.withLive(Fiber.join(recordedOutcome).pipe(Effect.timeout("2 seconds"))),
        );
        assert.equal(recorded?.lastRunStatus, "succeeded");
        assert.equal(recorded?.lastRunError, null);
        assert.isTrue(yield* Ref.get(continued));
        assert.equal(recorded?.runCount, 1);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "does not treat an unrelated new run as a usage-limit continuation and still follows the real one",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:usage-limit-unrelated");
      const threadId = ThreadId.make("thread:usage-limit-unrelated");
      const sent = yield* Ref.make("");
      const continued = yield* Ref.make(false);
      const rootNodeId = "node:root";
      const endedAt = DateTime.makeUnsafe("2026-11-01T07:00:00.000Z");
      const runs = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([
        {
          id: "run:2",
          status: "failed",
          rootNodeId,
          ordinal: 1,
          userMessageId: "",
          startedAt: endedAt,
          requestedAt: endedAt,
          completedAt: endedAt,
        },
        {
          id: "run:3",
          status: "completed",
          rootNodeId,
          ordinal: 2,
          userMessageId: "message:unrelated",
          startedAt: DateTime.makeUnsafe("2026-11-01T06:58:00.000Z"),
          requestedAt: DateTime.makeUnsafe("2026-11-01T06:58:00.000Z"),
          completedAt: DateTime.makeUnsafe("2026-11-01T06:59:00.000Z"),
        },
      ]);
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              sendToThread: (input) => Ref.set(sent, input.messageId).pipe(Effect.as({} as never)),
              getThreadShell: () => Effect.succeed(threadShell(projectId)),
              getThreadEventSequence: () => Effect.succeed(0),
              streamStoredEventsFrom: (input) =>
                input?.eventType !== undefined
                  ? Stream.never
                  : Stream.fromEffect(
                      Effect.gen(function* () {
                        const messageId = yield* Ref.get(sent);
                        const current = yield* Ref.get(runs);
                        yield* Ref.set(continued, true);
                        yield* Ref.set(runs, [
                          ...current,
                          {
                            id: "run:4",
                            status: "completed",
                            rootNodeId,
                            ordinal: 3,
                            userMessageId: "message:continuation",
                            startedAt: endedAt,
                            requestedAt: endedAt,
                            completedAt: endedAt,
                            usageLimitContinuationOfRunId: "run:2",
                          },
                        ]);
                        return {
                          event: {
                            type: "run.created",
                            payload: { id: "run:4", userMessageId: messageId },
                          },
                        } as never;
                      }),
                    ),
              getProjectThreadRecords: (_thread, _fields, filter) =>
                Effect.gen(function* () {
                  const messageId = yield* Ref.get(sent);
                  const current = yield* Ref.get(runs).pipe(
                    Effect.map((all) =>
                      all.map((run) =>
                        run.id === "run:2" ? { ...run, userMessageId: messageId } : run,
                      ),
                    ),
                  );
                  const requestedRunIds =
                    filter?.runIds ??
                    (filter?.turnItemRunId === undefined ? undefined : [filter.turnItemRunId]);
                  const selected =
                    requestedRunIds === undefined
                      ? current
                      : current.filter((run) => requestedRunIds.includes(run.id as never));
                  return {
                    runs: selected,
                    messages: [{ id: messageId, runId: "run:2" }],
                    turnItems:
                      filter?.turnItemTypes?.includes("error") === true
                        ? selected
                            .filter((run) => run.status === "failed")
                            .map((run) => ({
                              type: "error",
                              status: "failed",
                              runId: run.id,
                              nodeId: rootNodeId,
                              failure: {
                                class: "usage_limit",
                                message: "Weekly usage limit reached",
                                code: null,
                                retryable: null,
                              },
                            }))
                        : [],
                  } as never;
                }),
              waitForThread: (input) =>
                Effect.gen(function* () {
                  const current = yield* Ref.get(runs);
                  return {
                    threadId: input.threadId,
                    run: current.find((candidate) => candidate.id === input.runId) ?? null,
                    timedOut: false,
                  } as never;
                }),
            }),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            NodeCrypto.layer,
            Scheduler.layer,
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert({
          id: ScheduledTaskId.make("task:usage-limit-unrelated"),
          title: "Usage limit unrelated",
          prompt: "Update the notes",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        const recordedOutcome = yield* service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
          Stream.filter(
            (current) =>
              current?.lastRunStatus === "succeeded" &&
              current.lastRunError === null &&
              current.lastRunInProgress !== true,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* service.runNow({ id: task.id });
        const recorded = Option.getOrUndefined(
          yield* TestClock.withLive(Fiber.join(recordedOutcome).pipe(Effect.timeout("2 seconds"))),
        );
        assert.equal(recorded?.lastRunStatus, "succeeded");
        assert.equal(recorded?.lastRunError, null);
        assert.isTrue(yield* Ref.get(continued));
        assert.equal(recorded?.runCount, 1);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "follows a manual continuation of a failed run and skips a cancelled unsent manual retry",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:manual-continuation");
      const threadId = ThreadId.make("thread:manual-continuation");
      const sent = yield* Ref.make("");
      const rootNodeId = "node:root";
      const endedAt = DateTime.makeUnsafe("2026-11-01T07:00:00.000Z");
      const runs = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([
        {
          id: "run:2",
          status: "failed",
          rootNodeId,
          ordinal: 1,
          userMessageId: "",
          startedAt: endedAt,
          requestedAt: endedAt,
          completedAt: endedAt,
        },
        {
          id: "run:3",
          status: "cancelled",
          rootNodeId,
          ordinal: 2,
          userMessageId: "message:manual-cancelled",
          startedAt: null,
          requestedAt: endedAt,
          completedAt: endedAt,
          manualContinuationOfRunId: "run:2",
        },
        {
          id: "run:4",
          status: "completed",
          rootNodeId,
          ordinal: 3,
          userMessageId: "message:manual-continuation",
          startedAt: endedAt,
          requestedAt: endedAt,
          completedAt: endedAt,
          manualContinuationOfRunId: "run:2",
        },
      ]);
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              sendToThread: (input) => Ref.set(sent, input.messageId).pipe(Effect.as({} as never)),
              getThreadShell: () => Effect.succeed(threadShell(projectId)),
              getThreadEventSequence: () => Effect.succeed(0),
              streamStoredEventsFrom: () => Stream.never,
              getProjectThreadRecords: (_thread, _fields, filter) =>
                Effect.gen(function* () {
                  const messageId = yield* Ref.get(sent);
                  const current = yield* Ref.get(runs).pipe(
                    Effect.map((all) =>
                      all.map((run) =>
                        run.id === "run:2" ? { ...run, userMessageId: messageId } : run,
                      ),
                    ),
                  );
                  const requestedRunIds =
                    filter?.runIds ??
                    (filter?.turnItemRunId === undefined ? undefined : [filter.turnItemRunId]);
                  const selected =
                    requestedRunIds === undefined
                      ? current
                      : current.filter((run) => requestedRunIds.includes(run.id as never));
                  return {
                    runs: selected,
                    messages: [{ id: messageId, runId: "run:2" }],
                    turnItems:
                      filter?.turnItemTypes?.includes("error") === true
                        ? selected
                            .filter((run) => run.status === "failed")
                            .map((run) => ({
                              type: "error",
                              status: "failed",
                              runId: run.id,
                              nodeId: rootNodeId,
                              failure: {
                                class: "usage_limit",
                                message: "Weekly usage limit reached",
                                code: null,
                                retryable: null,
                              },
                            }))
                        : [],
                  } as never;
                }),
              waitForThread: (input) =>
                Effect.gen(function* () {
                  const current = yield* Ref.get(runs);
                  return {
                    threadId: input.threadId,
                    run: current.find((candidate) => candidate.id === input.runId) ?? null,
                    timedOut: false,
                  } as never;
                }),
            }),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            NodeCrypto.layer,
            Scheduler.layer,
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert({
          id: ScheduledTaskId.make("task:manual-continuation"),
          title: "Manual continuation",
          prompt: "Update the notes",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        const recordedOutcome = yield* service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
          Stream.filter(
            (current) =>
              current?.lastRunStatus === "succeeded" &&
              current.lastRunError === null &&
              current.lastRunInProgress !== true,
          ),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* service.runNow({ id: task.id });
        const recorded = Option.getOrUndefined(
          yield* TestClock.withLive(Fiber.join(recordedOutcome).pipe(Effect.timeout("2 seconds"))),
        );
        assert.equal(recorded?.lastRunStatus, "succeeded");
        assert.equal(recorded?.lastRunError, null);
        assert.equal(recorded?.runCount, 1);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a bound run follows its thread when promotion moves it mid-send", () =>
  Effect.gen(function* () {
    const scratch = ProjectId.make("project:scratch");
    const promoted = ProjectId.make("project:promoted");
    const sends = yield* Ref.make<Array<{ projectId: ProjectId; commandId: string }>>([]);
    const shellProjects = yield* Ref.make([promoted, scratch, promoted]);
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: (input) =>
              Ref.updateAndGet(sends, (all) => [
                ...all,
                { projectId: input.projectId, commandId: input.commandId },
              ]).pipe(
                Effect.flatMap((all) =>
                  all.length < 3
                    ? Effect.fail(
                        new ThreadManagementService.ThreadManagementThreadNotFoundError({
                          projectId: input.projectId,
                          threadId: input.threadId,
                        }),
                      )
                    : Effect.succeed({} as never),
                ),
              ),
            getThreadShell: () =>
              Ref.modify(shellProjects, ([next, ...rest]) => [threadShell(next ?? promoted), rest]),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const threadId = ThreadId.make("thread:promoted-during-run");
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:promoted-during-run"),
        title: "Check in",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: promoted,
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });

      const result = yield* service.runNow({ id: task.id });

      assert.equal(result.threadId, threadId);
      const attempts = yield* Ref.get(sends);
      assert.deepEqual(
        attempts.map((attempt) => attempt.projectId),
        [promoted, scratch, promoted],
      );
      assert.equal(new Set(attempts.map((attempt) => attempt.commandId)).size, 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
it.effect("a fresh-session task launches one thread, then starts each later run fresh in it", () =>
  Effect.gen(function* () {
    const launches = yield* Ref.make(0);
    const sends = yield* Ref.make<Array<{ threadId: ThreadId; freshContext?: boolean }>>([]);
    const launched = ThreadId.make("thread:fresh-session-task");
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Ref.update(launches, (n) => n + 1).pipe(
                Effect.as({ threadId: launched, resumed: false } as never),
              ),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: () =>
              Effect.succeed({
                deletedAt: null,
                archivedAt: null,
                projectId: ProjectId.make("project:test"),
              } as never),
            sendToThread: (input) =>
              Ref.update(sends, (all) => [
                ...all,
                {
                  threadId: input.threadId,
                  ...(input.freshContext === undefined ? {} : { freshContext: input.freshContext }),
                },
              ]).pipe(Effect.as({} as never)),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const input = {
        id: ScheduledTaskId.make("task:fresh-session"),
        title: "Triage",
        prompt: "Triage new issues",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      } as const;
      yield* service.upsert({ ...input, threadMode: "fresh_session" });

      assert.equal((yield* service.runNow({ id: input.id })).threadId, launched);
      const { task } = yield* service.upsert({
        ...input,
        threadId: null,
        threadMode: "fresh_session",
      });
      assert.equal(task.threadId, launched);
      assert.equal(task.threadMode, "fresh_session");
      const legacy = yield* service.upsert({ ...input, threadId: null });
      assert.equal(legacy.task.threadId, launched);
      assert.equal(legacy.task.threadMode, "fresh_session");
      yield* service.runNow({ id: input.id });

      assert.equal(yield* Ref.get(launches), 1);
      assert.deepEqual(yield* Ref.get(sends), [{ threadId: launched, freshContext: true }]);
      const moved = yield* service.upsert({
        ...input,
        projectId: ProjectId.make("project:moved"),
        threadId: launched,
      });
      assert.equal(moved.task.threadId, null);
      assert.equal(moved.task.threadMode, "fresh_session");
      const unbound = yield* service.upsert({ ...input, threadMode: "new_thread" });
      assert.equal(unbound.task.threadId, null);
      // Clearing the thread keeps the mode, so the next run starts a thread for later runs.
      yield* service.upsert({ ...input, threadId: launched, threadMode: "continue" });
      const cleared = yield* service.upsert({
        ...input,
        threadId: null,
        unbindThread: true,
        threadMode: "continue",
      });
      assert.equal(cleared.task.threadId, null);
      assert.equal(cleared.task.threadMode, "continue");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a first run whose thread was deleted before it bound removes the task", () =>
  Effect.gen(function* () {
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Effect.succeed({
                threadId: ThreadId.make("thread:deleted"),
                resumed: false,
              } as never),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: () =>
              Effect.succeed({ deletedAt: DateTime.makeUnsafe("2026-11-03T00:00:00Z") } as never),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:thread-deleted-mid-launch"),
        title: "Triage",
        prompt: "Triage new issues",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        threadMode: "continue",
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      yield* service.runNow({ id: task.id });
      assert.deepEqual((yield* service.list()).tasks, []);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an unbound task's launch carries its name as a chosen title", () =>
  Effect.gen(function* () {
    const launchInputs = yield* Ref.make<
      Array<{ readonly title: string; readonly titleRenamed: boolean | undefined }>
    >([]);
    const launched = ThreadId.make("thread:named-task");
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: (input) =>
              Ref.update(launchInputs, (all) => [
                ...all,
                { title: input.title, titleRenamed: input.titleRenamed },
              ]).pipe(Effect.as({ threadId: launched, resumed: false } as never)),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const id = ScheduledTaskId.make("task:named");
      yield* service.upsert({
        id,
        title: "Nightly triage",
        prompt: "Triage new issues",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        threadMode: "new_thread",
      } as const);
      yield* service.runNow({ id });

      assert.deepEqual(yield* Ref.get(launchInputs), [
        { title: "Nightly triage", titleRenamed: true },
      ]);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a non-Git project uses its root unless a tracked repository was selected", () =>
  Effect.gen(function* () {
    const strategies = yield* Ref.make<Array<unknown>>([]);
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            isNonGitProject: () => Effect.succeed(true),
            resolveClientWorkspaceStrategy: () => Effect.succeed({ type: "root" } as const),
            launch: (input) =>
              Ref.update(strategies, (all) => [...all, input.workspaceStrategy]).pipe(
                Effect.as({ threadId: ThreadId.make("thread:legacy"), resumed: false } as never),
              ),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    const sql = yield* SqlClient.SqlClient;
    const now = "2026-11-16T00:00:00.000Z";
    const legacy = { type: "worktree", baseRef: "main", startFromOrigin: true };
    const tracked = { ...legacy, repositories: [{ path: "/work/api" }] };
    yield* insertRow(sql, { id: "task:legacy", next: null, enabled: 1, status: "never" }, now);
    yield* insertRow(sql, { id: "task:tracked", next: null, enabled: 1, status: "never" }, now);
    yield* sql`UPDATE scheduled_tasks SET workspace_strategy_json = ${JSON.stringify(legacy)} WHERE task_id = ${"task:legacy"}`;
    yield* sql`UPDATE scheduled_tasks SET workspace_strategy_json = ${JSON.stringify(tracked)} WHERE task_id = ${"task:tracked"}`;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.runNow({ id: ScheduledTaskId.make("task:legacy") });
      yield* service.runNow({ id: ScheduledTaskId.make("task:tracked") });
      assert.deepEqual(yield* Ref.get(strategies), [{ type: "root" }, tracked]);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each(["recreated under the same id", "moved to another project"] as const)(
  "a first run never binds its thread to a task %s",
  (change) =>
    Effect.gen(function* () {
      const launching = yield* Deferred.make<void>();
      const proceed = yield* Deferred.make<void>();
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              launch: () =>
                Deferred.succeed(launching, undefined).pipe(
                  Effect.andThen(Deferred.await(proceed)),
                  Effect.as({
                    threadId: ThreadId.make("thread:old-generation"),
                    resumed: false,
                  } as never),
                ),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            NodeCrypto.layer,
            Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const input = {
          id: ScheduledTaskId.make("task:recreated-mid-launch"),
          title: "Triage",
          prompt: "Triage new issues",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: ProjectId.make("project:test"),
          threadMode: "fresh_session",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        } as const;
        yield* service.upsert(input);
        const run = yield* Effect.forkChild(service.runNow({ id: input.id }));
        yield* Deferred.await(launching);
        if (change === "recreated under the same id") {
          yield* service.delete({ id: input.id });
          yield* TestClock.adjust("1 second");
          yield* service.upsert(input);
        } else {
          yield* service.upsert({ ...input, projectId: ProjectId.make("project:moved") });
        }
        yield* Deferred.succeed(proceed, undefined);
        yield* Fiber.await(run);

        const replacement = (yield* service.list()).tasks.find((task) => task.id === input.id);
        assert.equal(replacement?.threadId, null);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
it.effect("a run interrupted right after it reserves the task does not block the next run", () =>
  Effect.gen(function* () {
    const launches = yield* Ref.make(0);
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Ref.update(launches, (n) => n + 1).pipe(
                Effect.as({ threadId: ThreadId.make("thread:launched"), resumed: false } as never),
              ),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:interrupted-reservation"),
        title: "Check in",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });

      // The reservation is the first Set.add of the task id; interrupt the run right there.
      const add = Set.prototype.add;
      let interrupted = false;
      const first = yield* Effect.gen(function* () {
        using _reserve = vi.spyOn(Set.prototype, "add").mockImplementation(function (
          this: Set<unknown>,
          value: unknown,
        ) {
          const result = add.call(this, value);
          if (value === task.id && !interrupted) {
            interrupted = true;
            Fiber.getCurrent()?.interruptUnsafe();
          }
          return result;
        });
        return yield* service
          .runNow({ id: task.id })
          .pipe(Effect.forkChild, Effect.flatMap(Fiber.await));
      });
      assert.isTrue(interrupted);
      assert.isTrue(Exit.hasInterrupts(first));

      const second = yield* service.runNow({ id: task.id });
      assert.equal(second.threadId, ThreadId.make("thread:launched"));
      assert.equal(yield* Ref.get(launches), 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { status: "completed", expected: "removed" },
  { status: "cancelled", expected: "failed" },
] as const)(
  "a one-time run dispatched before a restart records its $status turn after it",
  ({ status, expected }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const projectId = ProjectId.make("project:test");
      const sent = yield* Ref.make("");
      const turn = yield* Ref.make<"running" | typeof status>("running");
      const watched = yield* Deferred.make<void>();
      const makeLayer = () =>
        ScheduledTaskService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
              Layer.mock(ThreadManagementService.ThreadManagementService)({
                sendToThread: (input) =>
                  Ref.set(sent, input.messageId).pipe(Effect.as({} as never)),
                getThreadShell: () => Effect.succeed(threadShell(projectId)),
                getThreadEventSequence: () => Effect.succeed(0),
                streamStoredEventsFrom: () => Stream.never,
                getProjectThreadRecords: () =>
                  Effect.gen(function* () {
                    const run = {
                      id: "run:1",
                      status: yield* Ref.get(turn),
                      rootNodeId: "node:root",
                    };
                    const userMessageId = yield* Ref.get(sent);
                    return {
                      runs: [{ ...run, userMessageId }],
                      messages: [{ id: userMessageId, runId: run.id }],
                      turnItems: [],
                    } as never;
                  }),
                waitForThread: (input) =>
                  Effect.gen(function* () {
                    const current = yield* Ref.get(turn);
                    // The first server stops while the turn is still going.
                    if (current === "running")
                      return yield* Deferred.succeed(watched, undefined).pipe(
                        Effect.andThen(Effect.never),
                      );
                    return {
                      threadId: input.threadId,
                      run: { id: "run:1", status: current, rootNodeId: "node:root" },
                      timedOut: false,
                    } as never;
                  }),
              }),
              Layer.mock(SecretRequests.SecretRequests)({}),
              Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                namedProjectsRoot: "/projects",
                isScratchProject: () => Effect.succeed(false),
              }),
              NodeCrypto.layer,
              Scheduler.layer,
            ),
          ),
        );
      const id = ScheduledTaskId.make("task:once");
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert({
          id,
          title: "Release notes",
          prompt: "Draft the release notes",
          enabled: true,
          schedule: { type: "once", runAt: "2026-11-01T07:01:00.000Z" },
          projectId,
          threadId: ThreadId.make("thread:once"),
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        yield* TestClock.adjust("2 minutes");
        yield* Deferred.await(watched);
        const [task] = (yield* service.list()).tasks;
        assert.equal(task?.lastRunStatus, "succeeded");
      }).pipe(Effect.provide(makeLayer()));

      yield* Ref.set(turn, status);
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* TestClock.adjust("1 minute");
        const tasks = (yield* service.list()).tasks;
        if (expected === "removed") assert.lengthOf(tasks, 0);
        else {
          assert.equal(tasks[0]?.lastRunStatus, "failed");
          assert.equal(tasks[0]?.lastRunError, "The run was cancelled.");
        }
      }).pipe(Effect.provide(makeLayer()));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a declined steer reads as queued until its own run starts, however long it waits", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:test");
    const sent = yield* Ref.make("");
    const messageRun = yield* Ref.make("run:active");
    const requeuedStatus = yield* Ref.make("queued");
    const declined = yield* Deferred.make<void>();
    const started = yield* Deferred.make<void>();
    const queuedWaits = yield* Ref.make(0);
    const waitingAgain = yield* Deferred.make<void>();
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: (input) =>
              Ref.set(sent, input.messageId).pipe(Effect.as({ delivery: "steered" } as never)),
            getThreadShell: () => Effect.succeed(threadShell(projectId)),
            getThreadEventSequence: () => Effect.succeed(0),
            streamStoredEventsFrom: () =>
              Stream.fromEffect(
                Deferred.await(declined).pipe(
                  Effect.andThen(Ref.get(sent)),
                  Effect.map(
                    (userMessageId) =>
                      ({
                        event: { type: "run.created", payload: { id: "run:3", userMessageId } },
                      }) as never,
                  ),
                ),
              ).pipe(Stream.concat(Stream.never)),
            getProjectThreadRecords: (_thread, _kinds, filter) =>
              Effect.map(
                Effect.all([Ref.get(sent), Ref.get(messageRun), Ref.get(requeuedStatus)]),
                ([userMessageId, runId, status]) =>
                  ({
                    runs: [
                      { id: "run:active", status: "running", userMessageId: "message:active" },
                      { id: "run:3", status, userMessageId },
                    ].filter((run) => filter?.runIds?.includes(run.id as never) ?? true),
                    messages: [{ id: userMessageId, runId }],
                  }) as never,
              ),
            waitForThread: (input) =>
              input.untilStarted === true
                ? // The first queued wait times out after a day; the watch waits again.
                  Ref.getAndUpdate(queuedWaits, (count) => count + 1).pipe(
                    Effect.flatMap((count) =>
                      count === 0
                        ? Effect.succeed("queued")
                        : Deferred.succeed(waitingAgain, undefined).pipe(
                            Effect.andThen(Deferred.await(started)),
                            Effect.andThen(Ref.get(requeuedStatus)),
                          ),
                    ),
                    Effect.map(
                      (status) =>
                        ({
                          threadId: input.threadId,
                          run: { id: input.runId, status },
                          timedOut: status === "queued",
                        }) as never,
                    ),
                  )
                : Effect.never,
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:watchdog"),
        title: "Watchdog",
        sendMode: "auto",
        prompt: "Check on the subagents",
        enabled: true,
        schedule: { type: "interval", everyMs: 1_200_000 },
        projectId,
        threadId: ThreadId.make("thread:coordinator"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const until = (predicate: (queued: boolean) => boolean) =>
        service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
          Stream.filter((current) => predicate(current?.lastRunQueued === true)),
          Stream.runHead,
          Effect.forkChild,
        );
      yield* service.runNow({ id: task.id });
      assert.notEqual((yield* service.list()).tasks[0]?.lastRunQueued, true);

      const queued = yield* until((isQueued) => isQueued);
      yield* Ref.set(messageRun, "run:3");
      yield* Deferred.succeed(declined, undefined);
      yield* Fiber.join(queued);

      const delivered = yield* until((isQueued) => !isQueued);
      yield* Deferred.await(waitingAgain);
      yield* Ref.set(requeuedStatus, "running");
      yield* Deferred.succeed(started, undefined);
      yield* Fiber.join(delivered);
      assert.equal((yield* service.list()).tasks[0]?.lastRunStatus, "succeeded");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const restartAfterInterruptedFixedTimeRun = (options: {
  readonly accepted: boolean;
  readonly slotAlreadyCompleted?: boolean;
  readonly rescheduledForTomorrow?: boolean;
  readonly storedNextAfterSlot?: boolean;
  readonly restartBeforeSlot?: boolean;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = (hour: number, minute: number, day: number, second = 0) =>
      DateTime.makeZonedUnsafe(
        { year: 2026, month: 9, day, hour, minute, second, millisecond: 0 },
        { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
      );
    const slot = at(9, 0, 9);
    const nextSlot = at(9, 0, 10);
    const startedAt =
      options.rescheduledForTomorrow || options.storedNextAfterSlot
        ? at(8, 59, 9, 59)
        : options.slotAlreadyCompleted
          ? at(9, 2, 9)
          : at(9, 0, 9, 1);
    const slotIso = DateTime.formatIso(DateTime.toUtc(slot));
    const nextSlotIso = DateTime.formatIso(DateTime.toUtc(nextSlot));
    const startedAtIso = DateTime.formatIso(DateTime.toUtc(startedAt));
    const initialRunCount = options.slotAlreadyCompleted ? 1 : 0;
    yield* insertRow(
      sql,
      {
        id: "fixed-interrupted",
        next: options.storedNextAfterSlot
          ? DateTime.formatIso(DateTime.toUtc(at(10, 0, 9)))
          : options.slotAlreadyCompleted || options.rescheduledForTomorrow
            ? nextSlotIso
            : slotIso,
        enabled: 1,
        status: "running",
        scheduleJson: '{"type":"fixed_time","timeOfDay":"09:00"}',
      },
      options.rescheduledForTomorrow
        ? DateTime.formatIso(DateTime.toUtc(at(9, 0, 9, 30)))
        : slotIso,
    );
    yield* sql`
      UPDATE scheduled_tasks
      SET last_run_at = ${startedAtIso}, run_count = ${initialRunCount}
      WHERE task_id = 'fixed-interrupted'
    `;
    if (options.accepted) {
      yield* sql`
        INSERT INTO orchestration_command_receipts
          (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
        VALUES (${`scheduled-task:fixed-interrupted:${DateTime.toEpochMillis(startedAt)}:scheduled`}, 'thread',
          'thread:fixed', 'thread.launch', ${startedAtIso}, 1, 'accepted', NULL)
      `;
    }

    yield* TestClock.setTime(
      options.restartBeforeSlot
        ? DateTime.toEpochMillis(slot) - 2_000
        : DateTime.toEpochMillis(startedAt) + 60_000,
    );
    const launches = yield* Ref.make<ReadonlyArray<string>>([]);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          Layer.provideMerge(
            ScheduledTaskService.layer,
            Layer.mergeAll(
              Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                launch: (input) =>
                  Ref.update(launches, (all) => [...all, input.initialMessage?.text ?? ""]).pipe(
                    Effect.as({
                      threadId: ThreadId.make("thread:once"),
                      resumed: false,
                    } as never),
                  ),
              }),
              Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                namedProjectsRoot: "/projects",
                isScratchProject: () => Effect.succeed(false),
              }),
              Layer.mock(ThreadManagementService.ThreadManagementService)({}),
              Layer.mock(SecretRequests.SecretRequests)({}),
              NodeCrypto.layer,
              Scheduler.layer,
            ),
          ),
        );
        yield* TestClock.adjust("6 seconds");
      }),
    );

    const [row] = yield* sql<{
      last_run_status: string;
      next_run_at: string | null;
      run_count: number;
    }>`SELECT last_run_status, next_run_at, run_count FROM scheduled_tasks WHERE task_id = 'fixed-interrupted'`;
    return { launches: yield* Ref.get(launches), row, nextSlotIso };
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

it.effect(
  "a fixed-time run a restart interrupted before dispatch still sends its prompt within the grace period",
  () =>
    Effect.gen(function* () {
      const { launches, row, nextSlotIso } = yield* restartAfterInterruptedFixedTimeRun({
        accepted: false,
      });
      assert.deepEqual(launches, ["Run task"]);
      assert.equal(row?.last_run_status, "succeeded");
      assert.equal(row?.next_run_at, nextSlotIso);
      assert.equal(row?.run_count, 1);
    }),
);

it.effect("a restart after the clock stepped back before the slot still sends an unsent run", () =>
  Effect.gen(function* () {
    const { launches, row, nextSlotIso } = yield* restartAfterInterruptedFixedTimeRun({
      accepted: false,
      restartBeforeSlot: true,
    });
    assert.deepEqual(launches, ["Run task"]);
    assert.equal(row?.next_run_at, nextSlotIso);
    assert.equal(row?.run_count, 1);
  }),
);

it.effect("a fixed-time run a restart interrupted after dispatch is not sent again", () =>
  Effect.gen(function* () {
    const { launches, row, nextSlotIso } = yield* restartAfterInterruptedFixedTimeRun({
      accepted: true,
    });
    assert.deepEqual(launches, []);
    assert.equal(row?.last_run_status, "failed");
    assert.equal(row?.next_run_at, nextSlotIso);
    assert.equal(row?.run_count, 1);
  }),
);

it.effect(
  "a fixed-time manual run interrupted before dispatch does not re-fire an already-completed slot",
  () =>
    Effect.gen(function* () {
      const { launches, row, nextSlotIso } = yield* restartAfterInterruptedFixedTimeRun({
        accepted: false,
        slotAlreadyCompleted: true,
      });
      assert.deepEqual(launches, []);
      assert.equal(row?.last_run_status, "failed");
      assert.equal(row?.next_run_at, nextSlotIso);
      assert.equal(row?.run_count, 2);
    }),
);

it.effect("a restart keeps tomorrow's slot when a task was rescheduled during a run", () =>
  Effect.gen(function* () {
    const { launches, row, nextSlotIso } = yield* restartAfterInterruptedFixedTimeRun({
      accepted: false,
      rescheduledForTomorrow: true,
    });
    assert.deepEqual(launches, []);
    assert.equal(row?.next_run_at, nextSlotIso);
    assert.equal(row?.run_count, 1);
  }),
);

it.effect("a restart still sends today's slot when the stored time is from another zone", () =>
  Effect.gen(function* () {
    const { launches, row, nextSlotIso } = yield* restartAfterInterruptedFixedTimeRun({
      accepted: false,
      storedNextAfterSlot: true,
    });
    assert.deepEqual(launches, ["Run task"]);
    assert.equal(row?.next_run_at, nextSlotIso);
  }),
);

it.effect(
  "a worktree task in a plain folder that holds tracked repositories keeps its worktree",
  () =>
    Effect.gen(function* () {
      const launched = yield* Ref.make<Array<{ readonly type: string }>>([]);
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              isNonGitProject: () => Effect.succeed(true),
              childWorktreeRepositories: () =>
                Effect.succeed([{ path: "/work/web" }, { path: "/work/api" }]),
              resolveClientWorkspaceStrategy: (input) =>
                Effect.succeed(input.workspaceStrategy as never),
              launch: (input) =>
                Ref.update(launched, (all) => [...all, input.workspaceStrategy]).pipe(
                  Effect.as({
                    threadId: ThreadId.make("thread:plain-folder"),
                    resumed: false,
                  } as never),
                ),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            NodeCrypto.layer,
            Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert({
          id: ScheduledTaskId.make("task:plain-folder"),
          title: "Nightly check",
          prompt: "Check the repositories.",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: ProjectId.make("project:plain-folder"),
          workspaceStrategy: { type: "worktree", baseRef: "main", startFromOrigin: true },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        assert.equal(task.workspaceStrategy.type, "worktree");
        yield* service.runNow({ id: task.id });
        assert.deepEqual(
          (yield* Ref.get(launched)).map((strategy) => strategy.type),
          ["worktree"],
        );
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("normalizes a task's legacy model selection before launching a thread", () =>
  Effect.gen(function* () {
    const serviceId = ModelServiceId.make("service-norm");
    const legacyModel = "cox-ms-d911cafd95636279836651ed3a891a4e6f86a3d94079dd56";
    const canonicalModel = modelServiceReadableId(serviceId, "gpt-6.2-sol");
    const launchModels = yield* Ref.make<ReadonlyArray<string>>([]);
    const launched = ThreadId.make("thread:legacy-model-task");
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: (input) =>
              Ref.update(launchModels, (all) => [...all, input.modelSelection.model]).pipe(
                Effect.as({ threadId: launched, resumed: false } as never),
              ),
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
          ServerSettings.layerTest({
            modelServices: {
              [serviceId]: {
                name: "Normalization",
                revision: 0,
                baseUrl: "https://normalization.test",
                headers: {},
                protocols: ["openai-chat"],
                models: [{ id: "gpt-6.2-sol", capabilities: null }],
                enabled: true,
              },
            },
            providerInstances: {
              [ProviderInstanceId.make("codex")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                modelService: {
                  modelIds: [],
                  sources: [{ serviceId, modelIds: [] }],
                  defaultModelRef: { serviceId, modelId: "gpt-6.2-sol" },
                },
              },
            },
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const id = ScheduledTaskId.make("task:legacy-model");
      yield* service.upsert({
        id,
        title: "Legacy model task",
        prompt: "Run with the canonical model",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        workspaceStrategy: { type: "root" },
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: legacyModel,
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        threadMode: "new_thread",
      });
      yield* service.runNow({ id });

      assert.deepEqual(yield* Ref.get(launchModels), [canonicalModel]);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
