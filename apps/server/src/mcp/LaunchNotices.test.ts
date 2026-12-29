import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as LaunchNotices from "./LaunchNotices.ts";

const callerId = ThreadId.make("thread:caller");
const threadId = ThreadId.make("thread:launched");
const runId = RunId.make("run:launched");
const projectId = ProjectId.make("project:launched");

it.effect("a restart keeps waiting for a launch notice", () =>
  Effect.gen(function* () {
    const database = yield* Layer.build(
      SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer), Layer.fresh),
    );
    const caller = {
      id: callerId,
      projectId,
      deletedAt: null,
      archivedAt: null,
    } as unknown as OrchestrationV2ThreadShell;
    const completed = {
      id: runId,
      status: "completed",
      restartCancelledBackgroundWork: [],
    } as unknown as OrchestrationV2Run;
    const server = (input: {
      readonly wait: () => Effect.Effect<ThreadManagement.ThreadManagementWaitResult>;
      readonly dispatch: (command: unknown) => Effect.Effect<unknown>;
    }) =>
      LaunchNotices.layer.pipe(
        Layer.provide(
          Layer.succeed(ThreadManagement.ThreadManagementService, {
            getThreadShell: () => Effect.succeed(caller),
            waitForThread: () => input.wait(),
            dispatch: (command: unknown) => input.dispatch(command) as never,
          } as unknown as ThreadManagement.ThreadManagementService["Service"]),
        ),
        Layer.provide(Layer.succeedContext(database)),
        Layer.fresh,
      );

    yield* Effect.scoped(
      Effect.gen(function* () {
        const notices = yield* LaunchNotices.LaunchNotices;
        yield* notices.watch({
          callerId,
          threadId,
          projectId,
          runId,
          link: null,
        });
        const sql = yield* SqlClient.SqlClient;
        expect(yield* sql`SELECT notice_key FROM launch_notices`).toHaveLength(1);
      }).pipe(
        Effect.provide(
          Layer.merge(
            server({
              wait: () => Effect.never,
              dispatch: () => Effect.void,
            }),
            Layer.succeedContext(database),
          ),
        ),
      ),
    );

    const delivered = yield* Deferred.make<unknown>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* LaunchNotices.LaunchNotices;
        const command = yield* Deferred.await(delivered);
        expect(command).toMatchObject({
          type: "message.dispatch",
          threadId: callerId,
          text: expect.stringContaining("ended: completed"),
        });
      }).pipe(
        Effect.provide(
          server({
            wait: () =>
              Effect.succeed({
                threadId,
                run: completed,
                resultRun: completed,
                timedOut: false,
              }),
            dispatch: (command) => Deferred.succeed(delivered, command).pipe(Effect.asVoid),
          }),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retries a failed notice read and dispatch until delivery", () =>
  Effect.gen(function* () {
    const database = yield* Layer.build(
      SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer), Layer.fresh),
    );
    const caller = {
      id: callerId,
      projectId,
      deletedAt: null,
      archivedAt: null,
    } as unknown as OrchestrationV2ThreadShell;
    const completed = {
      id: runId,
      status: "completed",
      restartCancelledBackgroundWork: [],
    } as unknown as OrchestrationV2Run;
    const makeServer = (
      wait: () => Effect.Effect<ThreadManagement.ThreadManagementWaitResult>,
      dispatch: (
        command: unknown,
      ) => Effect.Effect<unknown, Orchestrator.OrchestratorDispatchError>,
      sql: SqlClient.SqlClient,
    ) =>
      LaunchNotices.layer.pipe(
        Layer.provide(
          Layer.succeed(ThreadManagement.ThreadManagementService, {
            getThreadShell: () => Effect.succeed(caller),
            waitForThread: () => wait(),
            dispatch: (command: unknown) => dispatch(command) as never,
          } as unknown as ThreadManagement.ThreadManagementService["Service"]),
        ),
        Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
        Layer.fresh,
      );

    yield* Effect.scoped(
      Effect.gen(function* () {
        const notices = yield* LaunchNotices.LaunchNotices;
        yield* notices.watch({ callerId, threadId, projectId, runId, link: null });
        const sql = yield* SqlClient.SqlClient;
        expect(yield* sql`SELECT notice_key FROM launch_notices`).toHaveLength(1);
      }).pipe(
        Effect.provide(
          Layer.merge(
            makeServer(
              () => Effect.never,
              () => Effect.void,
              Context.get(database, SqlClient.SqlClient),
            ),
            Layer.succeedContext(database),
          ),
        ),
      ),
    );

    const noticesSql = Context.get(database, SqlClient.SqlClient);
    const readFailed = yield* Ref.make(false);
    const sql = new Proxy(noticesSql, {
      apply: (
        target,
        thisArg,
        args,
      ): Effect.Effect<unknown, Orchestrator.OrchestratorProjectionError> => {
        const query = Array.isArray(args[0]) ? args[0].join("") : "";
        if (!query.includes("FROM launch_notices"))
          return Reflect.apply(target, thisArg, args) as Effect.Effect<
            unknown,
            Orchestrator.OrchestratorProjectionError
          >;
        return Ref.getAndSet(readFailed, true).pipe(
          Effect.flatMap((failed) =>
            failed
              ? (Reflect.apply(target, thisArg, args) as Effect.Effect<
                  unknown,
                  Orchestrator.OrchestratorProjectionError
                >)
              : Effect.fail(
                  new Orchestrator.OrchestratorProjectionError({
                    threadId,
                    cause: "transient notice read failure",
                  }),
                ),
          ),
        );
      },
    }) as unknown as SqlClient.SqlClient;
    const delivered = yield* Deferred.make<unknown>();
    let dispatches = 0;
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* LaunchNotices.LaunchNotices;
        yield* TestClock.adjust("2 seconds");
        yield* TestClock.adjust("2 seconds");
        yield* TestClock.adjust("2 seconds");
        const command = yield* Deferred.await(delivered);
        expect(command).toMatchObject({
          type: "message.dispatch",
          threadId: callerId,
          text: expect.stringContaining("ended: completed"),
        });
      }).pipe(
        Effect.provide(
          makeServer(
            () =>
              Effect.succeed({
                threadId,
                run: completed,
                resultRun: completed,
                timedOut: false,
              }),
            (command) => {
              dispatches += 1;
              return dispatches === 1
                ? Effect.fail(
                    new Orchestrator.OrchestratorDispatchError({
                      commandId: CommandId.make("notice-dispatch"),
                      commandType: "message.dispatch",
                      cause: "busy",
                    }),
                  )
                : Deferred.succeed(delivered, command).pipe(Effect.asVoid);
            },
            sql,
          ),
        ),
      ),
    );
    expect(dispatches).toBe(2);
  }).pipe(Effect.provide(NodeServices.layer)),
);
