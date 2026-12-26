import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import WorkflowsMigration from "../persistence/Migrations/086_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/091_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/093_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/094_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/095_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/096_WorkflowRunSubject.ts";
import WorkflowPrunedRunReceiptsMigration from "../persistence/Migrations/103_WorkflowPrunedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/104_WorkflowRunTagIndex.ts";
import WorkflowRunReferenceLookupMigration from "../persistence/Migrations/105_WorkflowRunReferenceLookup.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/115_WorkflowRunResultPreviews.ts";
import WorkflowStudioMigration from "../persistence/Migrations/160_WorkflowStudio.ts";
import WorkflowCheckpointsMigration from "../persistence/Migrations/162_WorkflowCheckpoints.ts";
import WorkflowStepMessageMigration from "../persistence/Migrations/163_WorkflowStepMessage.ts";
import { type AgentResult, WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as Workflows from "./Workflows.ts";
import { agent } from "./workflowAgent.ts";
import { log, sleep, step, workflow } from "./workflow.ts";

it.effect("a workflow is refused when its phases, step phases or description do not read", () =>
  Effect.sync(() => {
    const payload = Schema.Struct({});
    assert.throws(
      () => workflow("dupes", { version: 1, payload, phases: ["a", "a"] }, () => Effect.void),
      /more than once/,
    );
    assert.throws(
      () =>
        workflow(
          "unknown",
          { version: 1, payload, phases: ["a"], stepPhases: { s: "b" } },
          () => Effect.void,
        ),
      /not in its phases/,
    );
    assert.throws(
      () =>
        workflow(
          "bad description",
          { version: 1, payload, description: 1 as unknown as string },
          () => Effect.void,
        ),
      /description must be text/,
    );
    const derived = workflow(
      "derived",
      { version: 1, payload, stepPhases: { first: "one", second: "two" } },
      () => Effect.void,
    );
    assert.deepInclude(derived, {
      phases: ["one", "two"],
      stepPhases: { first: "one", second: "two" },
      description: "",
    });
  }),
);

it.effect("phases and logs are kept by run, and replaying a run keeps no line twice", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cox-workflow-phases-" });
    const database = Layer.effectDiscard(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA journal_mode = WAL;`;
        yield* sql`PRAGMA synchronous = NORMAL;`;
      }),
    ).pipe(
      Layer.provideMerge(
        NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") }),
      ),
    );
    yield* Effect.provide(
      Effect.gen(function* () {
        yield* WorkflowsMigration;
        yield* WorkflowSkippedRunsMigration;
        yield* WorkflowRunTagsMigration;
        yield* WorkflowMailSenderMigration;
        yield* WorkflowPoolsMigration;
        yield* WorkflowRunSubjectMigration;
        yield* WorkflowPrunedRunReceiptsMigration;
        yield* WorkflowRunTagIndexMigration;
        yield* WorkflowRunReferenceLookupMigration;
        yield* WorkflowRunResultPreviewsMigration;
        yield* WorkflowStudioMigration;
        yield* WorkflowCheckpointsMigration;
        yield* WorkflowStepMessageMigration;
      }),
      database,
    );

    const research = yield* Ref.make(0);
    const retries = yield* Ref.make(0);
    const definition = workflow(
      "phased",
      {
        version: 1,
        payload: Schema.Struct({}),
        returns: Schema.Struct({
          first: Schema.Number,
          second: Schema.Number,
          reply: Schema.String,
        }),
        phases: ["research", "build"],
        stepPhases: {
          research: "research",
          retry: "build",
          work: "build",
          settle: "build",
        },
        description: "A workflow that says which phase its steps are in.",
      },
      () =>
        Effect.gen(function* () {
          yield* log("begin", "started");
          const first = yield* step(
            "research",
            { returns: Schema.Number, retry: { times: 0 } },
            Effect.flatMap(
              Ref.getAndUpdate(research, (seen) => seen + 1),
              (seen) => (seen === 0 ? Effect.fail("first try fails") : Effect.succeed(seen + 1)),
            ),
          );
          const second = yield* step(
            "retry",
            { returns: Schema.Number, retry: { times: 1 } },
            Effect.gen(function* () {
              yield* log("inside", "trying");
              const seen = yield* Ref.updateAndGet(retries, (count) => count + 1);
              if (seen === 1) return yield* Effect.fail("again");
              return seen;
            }),
          );
          const { value: reply } = yield* agent("work", { brief: "Do the work." });
          yield* sleep("settle", "1 millis");
          yield* log("done", "finished");
          return { first, second, reply };
        }),
    );
    assert.deepInclude(definition, {
      phases: ["research", "build"],
      stepPhases: { research: "research", retry: "build", work: "build", settle: "build" },
      description: "A workflow that says which phase its steps are in.",
    });

    const agents = WorkflowAgents.of({
      start: (input) => Effect.succeed({ threadId: "phased-thread", turnId: input.key }),
      result: () =>
        Effect.succeed<AgentResult>({
          ending: "completed",
          detail: "",
          reply: "agent says hi",
        }),
      interrupt: () => Effect.succeed<"stopped" | "ended">("ended"),
    });
    const env = Layer.provideMerge(
      WorkflowEngine.layer([definition]).pipe(Layer.provide(Layer.succeed(WorkflowAgents, agents))),
      Layer.merge(database, NodeCrypto.layer),
    );
    const clock = yield* Latch.make(true);
    const run = Effect.scoped(
      Effect.provide(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const sql = yield* SqlClient.SqlClient;
          const { runId } = yield* workflows.start("phased", {}, { idempotencyKey: "phased-1" });
          const paused = yield* workflows.waitFor(runId, (current) => current.status === "paused");
          assert.include(paused.detail ?? "", "first try fails");
          const soFar = yield* sql<{ readonly message: string }>`
            SELECT message FROM workflow_run_logs WHERE run_id = ${runId} ORDER BY seq
          `;
          assert.deepStrictEqual(
            soFar.map((row) => row.message),
            ["started"],
          );

          yield* workflows.resume(runId);
          const done = yield* workflows.waitFor(runId, (current) => current.status === "completed");
          assert.deepStrictEqual(done.result, { first: 2, second: 2, reply: "agent says hi" });

          const phases = yield* sql<{ readonly step: string; readonly phase: string }>`
            SELECT step, phase FROM workflow_step_phases WHERE run_id = ${runId} ORDER BY step
          `;
          assert.deepStrictEqual(Object.fromEntries(phases.map((row) => [row.step, row.phase])), {
            research: "research",
            retry: "build",
            work: "build",
            settle: "build",
          });

          const logs = yield* sql<{ readonly at: string; readonly message: string }>`
            SELECT at, message FROM workflow_run_logs WHERE run_id = ${runId} ORDER BY seq
          `;
          assert.deepStrictEqual(
            logs.map((row) => row.message),
            ["started", "trying", "finished"],
          );
          for (const row of logs) assert.isTrue(Number.isFinite(Date.parse(row.at)));
        }),
        env,
      ),
    );
    yield* Effect.raceFirst(
      run,
      Effect.forever(Effect.andThen(clock.await, TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
