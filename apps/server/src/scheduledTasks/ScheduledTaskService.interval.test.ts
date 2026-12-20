import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ScheduledTaskUpsertInput, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Ref from "effect/Ref";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, vi } from "vite-plus/test";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

afterEach(() => vi.unstubAllEnvs());

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  Scheduler.layer,
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({
    launch: () => Effect.die("synthetic dispatch failure"),
    resolveClientWorkspaceStrategy: () => Effect.succeed({ type: "root" } as const),
    isNonGitProject: (projectId) => Effect.succeed(projectId === "project-plain-folder"),
  }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
);
const serviceLayer = ScheduledTaskService.layer.pipe(Layer.provide(dependencies));
const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const input = {
  commandId: "interval-duration",
  title: "Interval review",
  prompt: "Review the open pull requests.",
  enabled: true,
  projectId: "project-interval-duration",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

it.effect("stores a root launch for an ordinary folder", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const decoded = yield* decodeInput({
      ...input,
      projectId: "project-plain-folder",
      workspaceStrategy: { type: "worktree", baseRef: "main", startFromOrigin: true },
      schedule: { type: "interval", everyMs: 60_000 },
    });
    const { task } = yield* service.upsert(decoded);
    expect(task.workspaceStrategy).toEqual({ type: "root" });
  }).pipe(
    Effect.provide(serviceLayer),
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);

it.effect.each([
  {
    firstRunAt: "2026-04-01T12:02:00.000Z",
    now: "2026-04-01T12:01:00.000Z",
    initial: "2026-04-01T12:02:00.000Z",
    afterDueRun: "2026-04-01T12:03:00.000Z",
  },
  {
    firstRunAt: "2026-04-01T12:00:01.000Z",
    now: "2026-04-01T12:00:00.000Z",
    initial: "2026-04-01T12:00:01.000Z",
    afterDueRun: "2026-04-01T12:01:01.000Z",
  },
  {
    firstRunAt: "2026-04-01T11:58:01.000Z",
    now: "2026-04-01T12:00:00.000Z",
    initial: "2026-04-01T12:00:01.000Z",
    afterDueRun: "2026-04-01T12:01:01.000Z",
  },
] as const)(
  "uses firstRunAt recurrence from $firstRunAt at $now",
  ({ firstRunAt, now, initial, afterDueRun }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(now));
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const decoded = yield* decodeInput({
          ...input,
          schedule: { type: "interval", everyMs: 60_000, firstRunAt },
        });
        const created = yield* service.upsert(decoded);
        expect(created.task.nextRunAt).toBe(initial);
        const earlyManual = yield* service.runNow({ id: created.task.id });
        expect(earlyManual.task.nextRunAt).toBe(initial);
        yield* TestClock.setTime(Date.parse(initial));
        const completed = yield* service.runNow({ id: created.task.id });
        expect(completed.task.nextRunAt).toBe(afterDueRun);
      }).pipe(Effect.provide(serviceLayer));
    }).pipe(
      Effect.provideService(ServerActivation, Effect.never),
      Effect.provide(SqlitePersistence.layerMemory),
    ),
);

it.effect("keeps an interval edited during Run now", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const manualLayer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          dependencies,
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Deferred.succeed(entered, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as({
                  threadId: ThreadId.make("thread:manual-interval"),
                  resumed: false,
                } as never),
              ),
            isNonGitProject: () => Effect.succeed(false),
          }),
        ),
      ),
    );

    yield* TestClock.setTime(Date.parse("2026-07-01T12:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput({
        ...input,
        schedule: { type: "interval", everyMs: 10 * 60_000 },
      });
      const { task } = yield* service.upsert(original);
      yield* TestClock.adjust("10 seconds");
      const manual = yield* service.runNow({ id: task.id }).pipe(Effect.forkChild);
      yield* Deferred.await(entered);

      yield* TestClock.adjust("1 minute");
      const edited = yield* service.upsert({
        ...original,
        id: task.id,
        schedule: { type: "interval", everyMs: 4 * 60_000 },
      });
      expect(edited.task.nextRunAt).toBe("2026-07-01T12:05:10.000Z");

      yield* TestClock.adjust("2 minutes");
      yield* Deferred.succeed(release, undefined);
      const completed = yield* Fiber.join(manual);
      expect(completed.task.lastRunStatus).toBe("succeeded");
      expect(completed.task.nextRunAt).toBe(edited.task.nextRunAt);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(edited.task.nextRunAt);

      yield* TestClock.adjust("30 seconds");
      const unchanged = yield* service.runNow({ id: task.id });
      expect(unchanged.task.nextRunAt).toBe("2026-07-01T12:07:40.000Z");
    }).pipe(Effect.provide(manualLayer));
  }).pipe(
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);

it.effect.each([
  {
    zone: "America/New_York",
    from: "2026-03-08T06:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-03-08T08:30:00.000Z",
  },
  {
    zone: "America/New_York",
    from: "2026-11-01T05:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-11-01T07:30:00.000Z",
  },
  {
    zone: "America/New_York",
    from: "2026-11-01T06:30:00.000Z",
    everyMs: 60_000,
    expected: "2026-11-01T06:31:00.000Z",
  },
  {
    zone: "UTC",
    from: "2026-11-01T06:30:00.000Z",
    everyMs: 60_000,
    expected: "2026-11-01T06:31:00.000Z",
  },
  {
    zone: "Asia/Tokyo",
    from: "2026-03-08T06:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-03-08T08:30:00.000Z",
  },
] as const)("persists elapsed interval $zone from $from", ({ zone, from, everyMs, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", zone);
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({ ...input, schedule: { type: "interval", everyMs } });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);

      const paused = yield* service.setEnabled({ id: created.task.id, enabled: false });
      expect(paused.task.nextRunAt).toBeNull();
      const resumed = yield* service.setEnabled({ id: created.task.id, enabled: true });
      expect(resumed.task.nextRunAt).toBe(expected);

      // Exercise completion rescheduling without starting any provider process.
      const completed = yield* service.runNow({ id: created.task.id });
      expect(completed.task.lastRunStatus).toBe("failed");
      expect(completed.threadId).toBeNull();
      expect(completed.task.runCount).toBe(1);
      expect(completed.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(
    // Keep the real scheduler parked while exercising finite service actions.
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);

it.effect.each([
  { from: "2026-03-07T23:30:00.000Z", expected: "2026-03-08T13:00:00.000Z" },
  { from: "2026-10-31T23:30:00.000Z", expected: "2026-11-01T14:00:00.000Z" },
] as const)("keeps fixed-time schedules on the local calendar from $from", ({ from, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "America/New_York");
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "fixed_time", timeOfDay: "09:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);

it.effect("keeps a one-time task due when an edited-out gate skips the run", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    yield* seedGateProject("/repo");
    const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
    const gatedLayer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          dependencies,
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: (request) =>
              Ref.update(prompts, (all) => [...all, request.initialMessage?.text ?? ""]).pipe(
                Effect.andThen(Effect.die("synthetic")),
              ),
          }),
          Layer.mock(ProcessRunner.ProcessRunner)({
            run: () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.as({ code: 1, timedOut: false } as never),
              ),
          }),
        ),
      ),
    );
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput({
        ...input,
        gateScript: "test -f ready",
        workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
        schedule: { type: "once", runAt: "2026-11-01T08:01:00.000Z" },
      });
      const { task } = yield* service.upsert(original, "operator");
      yield* TestClock.adjust("66 seconds");
      yield* Deferred.await(started);
      const edited = yield* service.upsert(
        {
          ...original,
          id: task.id,
          gateScript: null,
          prompt: "Updated",
        },
        "operator",
      );
      expect(edited.task.nextRunAt).toBe(task.nextRunAt);
      yield* Deferred.succeed(finish, undefined);
      yield* TestClock.adjust("15 seconds");
      expect(yield* Ref.get(prompts)).toEqual(["Updated"]);
    }).pipe(Effect.provide(gatedLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const seedGateProject = Effect.fnUntraced(function* (folder: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: input.projectId,
    title: "Project",
    workspace_root: folder,
    scripts_json: "[]",
    created_at: "2026-11-01T08:00:00.000Z",
    updated_at: "2026-11-01T08:00:00.000Z",
  })}`;
});

it.effect("starts a timed run only after its gate script exits 0", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* fs.makeTempDirectoryScoped();
    yield* seedGateProject(folder);
    const launched = yield* Deferred.make<void>();
    const gatedLayer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          dependencies,
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: () =>
              Deferred.succeed(launched, undefined).pipe(Effect.andThen(Effect.die("synthetic"))),
          }),
          ProcessRunner.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          gateScript:
            process.platform === "win32"
              ? "if exist ready (exit /b 0) else (exit /b 1)"
              : "test -f ready",
          workspaceStrategy: { type: "existing_worktree", worktreePath: folder },
          schedule: { type: "interval", everyMs: 60_000 },
        }),
        "operator",
      );
      const skipped = yield* Effect.forkChild(
        service.subscribeList().pipe(
          Stream.filter(({ tasks }) => tasks[0]?.nextRunAt !== task.nextRunAt),
          Stream.runHead,
        ),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust("66 seconds");
      yield* Fiber.join(skipped);
      expect(yield* Deferred.isDone(launched)).toBe(false);
      expect((yield* service.list()).tasks[0]?.lastRunStatus).toBe("never");

      yield* fs.writeFileString(path.join(folder, "ready"), "ready");
      yield* TestClock.adjust("60 seconds");
      yield* Deferred.await(launched);
    }).pipe(Effect.provide(gatedLayer));
  }).pipe(
    Effect.scoped,
    Effect.provide(SqlitePersistence.layerMemory.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it.effect.each([
  { worktreePath: "/worktree", expected: "/worktree" },
  { worktreePath: null, expected: "/project" },
  { worktreePath: "/cleaned-up", expected: "/project" },
])(
  "checks a bound thread's gate script in $expected when its worktree is $worktreePath",
  ({ worktreePath, expected }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
      const gateCwds = yield* Queue.unbounded<string | undefined>();
      const gatedLayer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            dependencies,
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({
                  projectId: input.projectId,
                  worktreePath,
                  deletedAt: null,
                  archivedAt: null,
                } as never),
              getThreadRecords: () => Effect.succeed({ runs: [], messages: [] } as never),
            }),
            Layer.mock(ProcessRunner.ProcessRunner)({
              run: ({ cwd }) =>
                cwd === "/cleaned-up"
                  ? Effect.fail(
                      new ProcessRunner.ProcessSpawnError({
                        command: "/bin/sh",
                        argumentCount: 2,
                        cwd,
                        cause: PlatformError.systemError({
                          _tag: "NotFound",
                          module: "ChildProcess",
                          method: "spawn",
                        }),
                      }),
                    )
                  : Queue.offer(gateCwds, cwd).pipe(
                      Effect.as({ code: 1, timedOut: false } as never),
                    ),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        yield* seedGateProject("/project");
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(
          yield* decodeInput({
            ...input,
            threadId: "thread-gated",
            gateScript: "test -f ready",
            schedule: { type: "interval", everyMs: 60_000 },
          }),
          "operator",
        );
        yield* TestClock.adjust("66 seconds");
        expect(yield* Queue.take(gateCwds)).toBe(expected);
      }).pipe(Effect.provide(gatedLayer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a gate that fails after the clock steps back does not reopen its slot", () =>
  Effect.gen(function* () {
    const slot = DateTime.makeZonedUnsafe(
      { year: 2026, month: 7, day: 1, hour: 9, minute: 0, second: 0, millisecond: 0 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
    yield* seedGateProject("/repo");
    const slotMs = DateTime.toEpochMillis(slot);
    yield* TestClock.setTime(slotMs - 60_000);
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const gatedLayer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          dependencies,
          Layer.mock(Scheduler.Scheduler)({
            register: (name, work) =>
              name !== "scheduled-tasks"
                ? Effect.void
                : Effect.context<Effect.Services<typeof work>>().pipe(
                    Effect.flatMap((context) =>
                      Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                    ),
                  ),
          }),
          Layer.mock(ProcessRunner.ProcessRunner)({
            run: () =>
              TestClock.setTime(slotMs - 30_000).pipe(
                Effect.as({ code: 1, timedOut: false } as never),
              ),
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          gateScript: "test -f ready",
          workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          schedule: { type: "fixed_time", timeOfDay: "09:00" },
        }),
        "operator",
      );
      const skipped = yield* Effect.forkChild(
        service.subscribeList().pipe(
          Stream.filter(({ tasks }) => tasks[0]?.updatedAt !== task.updatedAt),
          Stream.runHead,
        ),
      );
      yield* Effect.yieldNow;
      yield* TestClock.setTime(slotMs + 142);
      yield* Effect.flatten(Ref.get(runDueWork));
      yield* Fiber.join(skipped);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(
        DateTime.formatIso(DateTime.toUtc(DateTime.add(slot, { days: 1 }))),
      );
    }).pipe(Effect.provide(gatedLayer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "only permits an operator to save, change, or clear a gate, including idempotent replays",
  () =>
    Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const taskInput = yield* decodeInput({
        ...input,
        schedule: { type: "interval", everyMs: 60000 },
      });
      const gated = { ...taskInput, gateScript: "test -f ready" };
      expect((yield* Effect.flip(service.upsert(gated))).message).toContain("operator");
      const { task } = yield* service.upsert(gated, "operator");
      expect((yield* Effect.flip(service.upsert(taskInput))).message).toContain("operator");
      expect(
        (yield* Effect.flip(service.upsert({ ...taskInput, id: task.id, gateScript: null })))
          .message,
      ).toContain("operator");
      expect((yield* service.upsert(taskInput, "operator")).task.gateScript).toBe("test -f ready");
      expect(
        (yield* service.upsert({ ...taskInput, gateScript: null }, "operator")).task.gateScript,
      ).toBeUndefined();
      expect((yield* service.upsert(taskInput)).task.id).toBe(task.id);
    }).pipe(
      Effect.provide(serviceLayer),
      Effect.provideService(ServerActivation, Effect.never),
      Effect.provide(SqlitePersistence.layerMemory),
    ),
);

it.effect.each(["error", "timeout"] as const)(
  "records a gate %s and advances without launching a provider",
  (outcome) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
      yield* seedGateProject("/repo");
      const run: ProcessRunner.ProcessRunner["Service"]["run"] = (options) => {
        expect(options.timeout).toBe("60 seconds");
        expect(options.maxOutputBytes).toBe(4096);
        expect(options.outputMode).toBe("truncate");
        return outcome === "timeout"
          ? Effect.succeed({
              code: null,
              timedOut: true,
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            })
          : Effect.fail(
              new ProcessRunner.ProcessSpawnError({
                command: options.command,
                argumentCount: options.args.length,
                cause: new Error("fixture spawn failure"),
              }),
            );
      };
      const gatedLayer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.merge(dependencies, Layer.succeed(ProcessRunner.ProcessRunner, { run })),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert(
          yield* decodeInput({
            ...input,
            gateScript: "test -f ready",
            workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
            schedule: { type: "interval", everyMs: 60000 },
          }),
          "operator",
        );
        const updated = yield* Effect.forkChild(
          service.subscribeList().pipe(
            Stream.filter(({ tasks }) => tasks[0]?.lastRunStatus === "failed"),
            Stream.runHead,
          ),
        );
        yield* TestClock.adjust("66 seconds");
        yield* Fiber.join(updated);
        const saved = yield* service.find(task.id);
        expect(saved?.runCount).toBe(0);
        expect(saved?.lastRunAt).toBeNull();
        expect(saved?.lastRunError).toContain(
          outcome === "timeout" ? "timed out" : "could not run",
        );
        expect(saved?.nextRunAt).not.toBe(task.nextRunAt);
      }).pipe(Effect.provide(gatedLayer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
