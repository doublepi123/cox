import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import type { WorkflowRun, WorkflowStudioResult, WorkflowStep } from "@t3tools/contracts";
import { ProjectId, ProviderInstanceId, RunId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as WorkflowStudioStore from "./WorkflowStudioStore.ts";
import { teamBudgetAllowsNext } from "./WorkflowStepUsage.ts";
import * as Workflows from "./Workflows.ts";

interface SentMessage {
  readonly commandId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly text: string;
  readonly mode: string;
  readonly createdBy: string;
  readonly creationSource: string;
}

const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const jsonOf = (text: string | null): Schema.Json | null =>
  text === null ? null : (JSON.parse(text) as Schema.Json);

const unusedThreadMethod = () =>
  Effect.die("ThreadManagementService method is not used in the studio store test");

const unusedThreadStream = () =>
  Stream.die("ThreadManagementService stream is not used in the studio store test");

const threadServiceDefaults = {
  searchThreadStream: unusedThreadStream,
  searchThread: unusedThreadMethod,
  ensureLegacyTranscript: unusedThreadMethod,
  dispatch: unusedThreadMethod,
  getThreadHistoryPage: unusedThreadMethod,
  getTimelinePage: unusedThreadMethod,
  getMessageCount: unusedThreadMethod,
  getTranscriptByteFloor: unusedThreadMethod,
  getTurnItem: unusedThreadMethod,
  getThreadRecords: unusedThreadMethod,
  getWorkspaceMoveBlocker: unusedThreadMethod,
  hasUnsettledCheckpointCapture: unusedThreadMethod,
  hasUnreadSteer: unusedThreadMethod,
  awaitActiveSteerDelivery: unusedThreadMethod,
  getThreadProjection: unusedThreadMethod,
  getCheckpointContext: unusedThreadMethod,
  getThreadSnapshot: unusedThreadMethod,
  getThreadTranscript: unusedThreadMethod,
  getThreadSnapshotWindow: unusedThreadMethod,
  getProjectThreadRecords: unusedThreadMethod,
  getShellSnapshot: unusedThreadMethod,
  listActiveSubagentThreadIds: unusedThreadMethod,
  countThreads: unusedThreadMethod,
  listActiveShellIndex: unusedThreadMethod,
  listActiveThreadPage: unusedThreadMethod,
  listOlderSettledThreads: unusedThreadMethod,
  readShellSnapshot: unusedThreadMethod,
  listAppOwnedChildThreadIds: unusedThreadMethod,
  findAppOwnedTaskThreadId: unusedThreadMethod,
  getThreadLinkMetadata: unusedThreadMethod,
  listProjectThreads: unusedThreadMethod,
  steerQueuedRun: unusedThreadMethod,
  submitRunOutput: unusedThreadMethod,
  assertProviderInstanceEnabled: unusedThreadMethod,
  isProviderInstanceEnabledForProject: unusedThreadMethod,
  hasReceipt: unusedThreadMethod,
  hasAcceptedReceipt: unusedThreadMethod,
  waitForThread: unusedThreadMethod,
  closeAfterRun: unusedThreadMethod,
  closeThread: unusedThreadMethod,
  settleAfterRun: unusedThreadMethod,
  settleThread: unusedThreadMethod,
  interruptThread: unusedThreadMethod,
  stopWorkflow: unusedThreadMethod,
  stopOmoBrowser: unusedThreadMethod,
  omoSubagentConsole: unusedThreadMethod,
  nativeHandoff: unusedThreadMethod,
  ompControl: unusedThreadMethod,
  nativeSideQuestionAsk: unusedThreadMethod,
  nativeSideQuestionCancel: unusedThreadMethod,
  nativeSideQuestionHistory: unusedThreadMethod,
  forceStopThread: unusedThreadMethod,
  awaitBackgroundTasks: unusedThreadMethod,
  stopDelegatedTasks: unusedThreadMethod,
  getThreadEventSequence: unusedThreadMethod,
  recoverDelegatedTask: unusedThreadMethod,
  delegatedTaskResultPending: unusedThreadMethod,
  recoveredQuestionPending: unusedThreadMethod,
  streamStoredEvents: unusedThreadStream(),
  streamStoredEventsFrom: unusedThreadStream,
  streamDomainEvents: unusedThreadStream(),
  streamReactorEvents: unusedThreadStream,
} satisfies Omit<ThreadManagement.ThreadManagementServiceShape, "getThreadShell" | "sendToThread">;

const sentResult = (
  input: ThreadManagement.ThreadManagementSendInput,
): ThreadManagement.ThreadManagementSendResult => ({
  dispatch: { sequence: 0, storedEvents: [] },
  message: {
    id: input.messageId,
    threadId: input.threadId,
    runId: null,
    nodeId: null,
    role: "user",
    text: input.text,
    attachments: input.attachments,
    streaming: false,
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    createdAt: EPOCH,
    updatedAt: EPOCH,
  },
  run: {
    id: RunId.make(`run:${input.messageId}`),
    threadId: input.threadId,
    ordinal: 1,
    providerInstanceId: input.modelSelection?.instanceId ?? ProviderInstanceId.make("codex"),
    modelSelection: input.modelSelection ?? {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    },
    providerThreadId: null,
    userMessageId: input.messageId,
    rootNodeId: null,
    activeAttemptId: null,
    status: "queued",
    requestedAt: EPOCH,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  },
  turnItem: null,
  delivery: "queued",
});

const stack = (
  filename: string,
  sent: Array<SentMessage>,
  shells: ReadonlyMap<string, string>,
  archived: ReadonlySet<string> = new Set(),
  reads?: { get: number },
) => {
  const database = NodeSqliteClient.layer({ filename });
  const migrated = Layer.effectDiscard(runMigrations());
  const workflows = Layer.effect(
    Workflows.Workflows,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return Workflows.Workflows.of({
        ...Workflows.disabled,
        get: (runId) =>
          Effect.gen(function* () {
            if (reads !== undefined) reads.get += 1;
            const runs = yield* sql<{
              readonly run_id: string;
              readonly workflow: string;
              readonly version: number | bigint;
              readonly title: string;
              readonly status: string;
              readonly detail: string | null;
              readonly result_json: string | null;
              readonly pauses: number | bigint;
              readonly parent_run_id: string | null;
              readonly parent_wait: string | null;
              readonly started_at: string;
              readonly updated_at: string;
              readonly ended_at: string | null;
            }>`
              SELECT run_id, workflow, version, title, status, detail, result_json, pauses,
                parent_run_id, parent_wait, started_at, updated_at, ended_at
              FROM workflow_runs WHERE run_id = ${runId}
            `.pipe(Effect.orDie);
            const row = runs[0];
            if (row === undefined) {
              return yield* new Workflows.WorkflowRunNotFoundError({ runId });
            }
            const steps = yield* sql<{
              readonly name: string;
              readonly kind: string;
              readonly status: string;
              readonly attempts: number | bigint;
              readonly detail: string | null;
              readonly thread_id: string | null;
              readonly environment_id: string | null;
              readonly result_json: string | null;
              readonly said: string | null;
              readonly started_at: string;
              readonly ended_at: string | null;
            }>`
              SELECT name, kind, status, attempts, detail, thread_id, environment_id,
                result_json, said, started_at, ended_at
              FROM workflow_steps WHERE run_id = ${runId}
              ORDER BY started_at, rowid
            `.pipe(Effect.orDie);
            const run: WorkflowRun = {
              runId: row.run_id,
              workflow: row.workflow,
              version: Number(row.version),
              title: row.title,
              status: row.status as WorkflowRun["status"],
              detail: row.detail,
              result: jsonOf(row.result_json),
              pauses: Number(row.pauses),
              retired: false,
              resumesAt: null,
              parentRunId: row.parent_run_id,
              parentStep: row.parent_wait,
              startedAt: row.started_at,
              updatedAt: row.updated_at,
              endedAt: row.ended_at,
            };
            return {
              run,
              references: [],
              questions: [],
              steps: steps.map((step): WorkflowStep => ({
                name: step.name,
                kind: step.kind as WorkflowStep["kind"],
                status: step.status as WorkflowStep["status"],
                attempts: Number(step.attempts),
                detail: step.detail,
                threadId: step.thread_id,
                environmentId: step.environment_id,
                result: jsonOf(step.result_json),
                said: step.said,
                startedAt: step.started_at,
                endedAt: step.ended_at,
              })),
            };
          }),
      });
    }),
  );
  const threads = Layer.succeed(
    ThreadManagement.ThreadManagementService,
    ThreadManagement.ThreadManagementService.of({
      ...threadServiceDefaults,
      getThreadShell: (threadId) => {
        const projectId = shells.get(threadId);
        return Effect.succeed(
          projectId === undefined
            ? null
            : {
                ...liveThreadShell(threadId),
                projectId: ProjectId.make(projectId),
                deletedAt: null,
                archivedAt: archived.has(threadId) ? EPOCH : null,
              },
        );
      },
      sendToThread: (input) =>
        Effect.sync(() => {
          if (!sent.some((entry) => entry.commandId === input.commandId)) {
            const record: SentMessage = {
              commandId: input.commandId,
              messageId: input.messageId,
              threadId: input.threadId,
              projectId: input.projectId,
              text: input.text,
              mode: input.mode,
              createdBy: input.createdBy,
              creationSource: input.creationSource,
            };
            sent.push(record);
          }
          return sentResult(input);
        }),
    }),
  );
  return Layer.mergeAll(migrated, workflows, threads).pipe(Layer.provideMerge(database));
};

const insertRun = (
  sql: SqlClient.SqlClient,
  run: {
    readonly runId: string;
    readonly workflow: string;
    readonly title: string;
    readonly status: string;
    readonly startedAt: string;
    readonly endedAt?: string | null | undefined;
    readonly detail?: string | null | undefined;
    readonly result?: Schema.Json | null | undefined;
    readonly input?: Schema.Json | null | undefined;
  },
) =>
  sql`
    INSERT INTO workflow_runs (
      run_id, workflow, version, engine_tag, idempotency_key, title, status, detail,
      result_json, pauses, started_at, updated_at, ended_at, input_json
    ) VALUES (
      ${run.runId}, ${run.workflow}, 1, ${`${run.workflow}@1`}, ${run.runId}, ${run.title},
      ${run.status}, ${run.detail ?? null},
      ${run.result === undefined || run.result === null ? null : JSON.stringify(run.result)},
      0, ${run.startedAt}, ${run.endedAt ?? run.startedAt}, ${run.endedAt ?? null},
      ${run.input === undefined || run.input === null ? null : JSON.stringify(run.input)}
    )
  `.pipe(Effect.orDie);

const insertStep = (
  sql: SqlClient.SqlClient,
  step: {
    readonly runId: string;
    readonly name: string;
    readonly kind: string;
    readonly status: string;
    readonly detail?: string | null | undefined;
    readonly said?: string | null | undefined;
    readonly result?: Schema.Json | null | undefined;
    readonly threadId?: string | null | undefined;
    readonly turnId?: string | null | undefined;
    readonly startedAt: string;
    readonly endedAt?: string | null | undefined;
  },
) =>
  sql`
    INSERT INTO workflow_steps (
      run_id, name, kind, status, attempts, detail, thread_id, turn_id, result_json, said,
      started_at, ended_at
    ) VALUES (
      ${step.runId}, ${step.name}, ${step.kind}, ${step.status}, 1, ${step.detail ?? null},
      ${step.threadId ?? null}, ${step.turnId ?? null},
      ${step.result === undefined || step.result === null ? null : JSON.stringify(step.result)},
      ${step.said ?? null}, ${step.startedAt}, ${step.endedAt ?? step.startedAt}
    )
  `.pipe(Effect.orDie);

const insertProjectionRun = (
  sql: SqlClient.SqlClient,
  run: {
    readonly runId: string;
    readonly threadId: string;
    readonly model: string;
    readonly ordinal?: number | undefined;
  },
) =>
  sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, payload_json
    ) VALUES (
      ${run.runId}, ${run.threadId}, ${run.ordinal ?? 1}, 'codex', 'completed',
      '2026-01-02T00:00:00.000Z',
      ${JSON.stringify({
        id: run.runId,
        threadId: run.threadId,
        ordinal: run.ordinal ?? 1,
        providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: run.model },
        requestedAt: "2026-01-02T00:00:00.000Z",
      })}
    )
  `.pipe(Effect.orDie);

const insertProjectionAttempt = (
  sql: SqlClient.SqlClient,
  attempt: {
    readonly attemptId: string;
    readonly runId: string;
    readonly threadId: string;
    readonly ordinal?: number | undefined;
  },
) =>
  sql`
    INSERT INTO orchestration_v2_projection_run_attempts (
      attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
      provider_thread_id, status, payload_json
    ) VALUES (
      ${attempt.attemptId}, ${attempt.threadId}, ${attempt.runId}, ${attempt.ordinal ?? 1},
      'root-node', 'codex', ${`${attempt.threadId}-provider-thread`}, 'completed',
      ${JSON.stringify({
        id: attempt.attemptId,
        runId: attempt.runId,
        attemptOrdinal: attempt.ordinal ?? 1,
        rootNodeId: "root-node",
        providerInstanceId: "codex",
        providerThreadId: `${attempt.threadId}-provider-thread`,
        providerTurnId: null,
      })}
    )
  `.pipe(Effect.orDie);

const insertProjectionTurn = (
  sql: SqlClient.SqlClient,
  turn: {
    readonly turnId: string;
    readonly attemptId: string;
    readonly threadId: string;
    readonly ordinal?: number | undefined;
    readonly model?: string | undefined;
    readonly usage?: Schema.Json | undefined;
  },
) =>
  sql`
    INSERT INTO orchestration_v2_projection_provider_turns (
      provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id,
      ordinal, status, started_at, completed_at, payload_json
    ) VALUES (
      ${turn.turnId}, ${turn.threadId}, ${`${turn.threadId}-provider-thread`}, 'root-node',
      ${turn.attemptId}, ${turn.ordinal ?? 1}, 'completed', '2026-01-02T00:00:00.000Z',
      '2026-01-02T00:01:00.000Z',
      ${JSON.stringify({
        id: turn.turnId,
        providerThreadId: `${turn.threadId}-provider-thread`,
        nodeId: "root-node",
        runAttemptId: turn.attemptId,
        ordinal: turn.ordinal ?? 1,
        status: "completed",
        ...(turn.model === undefined ? {} : { model: turn.model }),
        ...(turn.usage === undefined ? {} : { turnTokenUsage: turn.usage }),
      })}
    )
  `.pipe(Effect.orDie);

const insertStudioRun = (
  sql: SqlClient.SqlClient,
  run: {
    readonly runId: string;
    readonly origin: string;
    readonly input?: Schema.Json | null | undefined;
    readonly source?: string | null | undefined;
    readonly fingerprint?: string | null | undefined;
    readonly threadId?: string | null | undefined;
    readonly wake?: boolean | undefined;
    readonly phases?: ReadonlyArray<string> | null | undefined;
  },
) =>
  sql`
    INSERT INTO workflow_studio_runs (
      run_id, origin, input_json, source, fingerprint, thread_id, wake, delivered, phases_json
    ) VALUES (
      ${run.runId}, ${run.origin},
      ${run.input === undefined || run.input === null ? null : JSON.stringify(run.input)},
      ${run.source ?? null}, ${run.fingerprint ?? null}, ${run.threadId ?? null},
      ${run.wake === true ? 1 : 0}, 0,
      ${run.phases === undefined || run.phases === null ? null : JSON.stringify(run.phases)}
    )
  `.pipe(Effect.orDie);

const insertStepPhase = (sql: SqlClient.SqlClient, runId: string, step: string, phase: string) =>
  sql`INSERT INTO workflow_step_phases (run_id, step, phase)
    VALUES (${runId}, ${step}, ${phase})`.pipe(Effect.orDie);

const databaseFile = () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cox-studio-store-" });
    return path.join(directory, "state.sqlite");
  });

it.effect("inspection keeps each run's studio data and journal apart", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun(sql, {
          runId: "r1",
          workflow: "fix-lint",
          title: "Fix the lint errors",
          status: "completed",
          result: { summary: "fixed 3 files" },
          input: { token: "secret-input" },
          startedAt: "2026-01-02T00:00:00.000Z",
          endedAt: "2026-01-02T00:05:00.000Z",
        });
        yield* insertRun(sql, {
          runId: "r2",
          workflow: "deploy",
          title: "Deploy the site",
          status: "completed",
          result: { summary: "deployed" },
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: "2026-01-01T00:05:00.000Z",
        });
        yield* insertStudioRun(sql, {
          runId: "r1",
          origin: "thread",
          input: { token: "secret-input" },
          source: "export default workflow",
          fingerprint: "fp-1",
          threadId: "chat-thread-1",
          wake: true,
          phases: ["plan", "apply"],
        });
        yield* insertStudioRun(sql, {
          runId: "r2",
          origin: "studio",
          source: "export default other",
          fingerprint: "fp-2",
          phases: ["ship"],
        });
        yield* insertStepPhase(sql, "r1", "analyse", "plan");
        yield* insertStepPhase(sql, "r1", "write", "apply");
        yield* insertStepPhase(sql, "r2", "deploy", "ship");
        yield* sql`INSERT INTO workflow_run_logs (run_id, at, message)
          VALUES ('r1', '2026-01-02T00:01:00.000Z', 'Scanned 12 files'),
                 ('r2', '2026-01-01T00:01:00.000Z', 'Scanned 99 files')`.pipe(Effect.orDie);

        const first = yield* WorkflowStudioStore.readInspection("r1");
        assert.equal(first.runId, "r1");
        assert.deepStrictEqual(first.inspection, {
          input: { token: "secret-input" },
          source: "export default workflow",
          fingerprint: "fp-1",
          origin: "thread",
          threadId: "chat-thread-1",
          phases: ["plan", "apply"],
          stepPhases: { analyse: "plan", write: "apply" },
          logs: [{ at: "2026-01-02T00:01:00.000Z", message: "Scanned 12 files" }],
        });
        const second = yield* WorkflowStudioStore.readInspection("r2");
        assert.equal(second.runId, "r2");
        assert.deepStrictEqual(second.inspection, {
          source: "export default other",
          fingerprint: "fp-2",
          origin: "studio",
          phases: ["ship"],
          stepPhases: { deploy: "ship" },
          logs: [{ at: "2026-01-01T00:01:00.000Z", message: "Scanned 99 files" }],
        });
        const missing = yield* Effect.result(WorkflowStudioStore.readInspection("gone"));
        assert.equal(missing._tag, "Failure");
        if (missing._tag === "Failure") {
          assert.equal(missing.failure._tag, "WorkflowRequestError");
        }
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("holds further team work at the spending threshold or on missing usage", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const runId = "metered";
        const startedAt = "2026-01-02T00:00:00.000Z";
        yield* insertRun(sql, {
          runId,
          workflow: "cox-task-team",
          title: "Build",
          status: "running",
          startedAt,
        });
        assert.isTrue(yield* teamBudgetAllowsNext(runId, 1));
        for (const i of [1, 2]) {
          const threadId = `worker-${i}`;
          const turnId = `run-${i}`;
          const attemptId = `attempt-${i}`;
          yield* insertStep(sql, {
            runId,
            name: threadId,
            threadId,
            turnId,
            kind: "agent",
            status: "completed",
            startedAt,
          });
          yield* insertProjectionRun(sql, { runId: turnId, threadId, model: "alpha", ordinal: 1 });
          yield* insertProjectionAttempt(sql, { runId: turnId, threadId, attemptId, ordinal: 1 });
          assert.isFalse(yield* teamBudgetAllowsNext(runId, 1));
          yield* insertProjectionTurn(sql, {
            turnId,
            threadId,
            attemptId,
            usage: {
              usageScope: "main_agent",
              usageStatus: "complete",
              costUsd: 0.5,
              inputTokens: 10,
              outputTokens: 20,
              hasSubagents: false,
            },
          });
          assert.strictEqual(yield* teamBudgetAllowsNext(runId, 1), i === 1);
        }
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("inspection reports each agent step's real usage from its own run and thread", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    const usage = (
      inputTokens: number,
      outputTokens: number,
      extra: {
        readonly reasoningTokens?: number;
        readonly cachedInputTokens?: number;
        readonly cacheCreationTokens?: number;
        readonly hasSubagents?: boolean;
      } = {},
    ) => ({
      usageScope: "main_agent" as const,
      usageStatus: "complete" as const,
      inputTokens,
      outputTokens,
      hasSubagents: extra.hasSubagents ?? false,
      ...(extra.reasoningTokens === undefined ? {} : { reasoningTokens: extra.reasoningTokens }),
      ...(extra.cachedInputTokens === undefined
        ? {}
        : { cachedInputTokens: extra.cachedInputTokens }),
      ...(extra.cacheCreationTokens === undefined
        ? {}
        : { cacheCreationTokens: extra.cacheCreationTokens }),
    });
    const first = usage(100, 40);
    const second = usage(200, 80, { reasoningTokens: 15 });
    const third = usage(300, 120, { cachedInputTokens: 25 });
    const fourth = usage(400, 160, { cacheCreationTokens: 10 });
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun(sql, {
          runId: "r-usage",
          workflow: "fix-lint",
          title: "Agent usage",
          status: "completed",
          startedAt: "2026-01-02T00:00:00.000Z",
          endedAt: "2026-01-02T00:05:00.000Z",
        });
        yield* insertStudioRun(sql, {
          runId: "r-usage",
          origin: "studio",
          source: "export default workflow",
          fingerprint: "fp-usage",
        });
        yield* insertStep(sql, {
          runId: "r-usage",
          name: "plan",
          kind: "agent",
          status: "completed",
          threadId: "shared-agent-thread",
          turnId: "orch-plan",
          startedAt: "2026-01-02T00:01:00.000Z",
        });
        yield* insertStep(sql, {
          runId: "r-usage",
          name: "write",
          kind: "agent",
          status: "completed",
          threadId: "shared-agent-thread",
          turnId: "orch-write",
          startedAt: "2026-01-02T00:02:00.000Z",
        });
        yield* insertProjectionRun(sql, {
          runId: "orch-old",
          threadId: "shared-agent-thread",
          model: "old-model",
          ordinal: 1,
        });
        yield* insertProjectionRun(sql, {
          runId: "orch-plan",
          threadId: "shared-agent-thread",
          model: "requested-plan-model",
          ordinal: 2,
        });
        yield* insertProjectionRun(sql, {
          runId: "orch-write",
          threadId: "shared-agent-thread",
          model: "gpt-selected",
          ordinal: 3,
        });
        yield* insertProjectionRun(sql, {
          runId: "orch-later",
          threadId: "shared-agent-thread",
          model: "later-model",
          ordinal: 4,
        });
        yield* insertProjectionAttempt(sql, {
          attemptId: "plan-attempt-1",
          runId: "orch-plan",
          threadId: "shared-agent-thread",
          ordinal: 1,
        });
        yield* insertProjectionAttempt(sql, {
          attemptId: "plan-attempt-2",
          runId: "orch-plan",
          threadId: "shared-agent-thread",
          ordinal: 2,
        });
        yield* insertProjectionAttempt(sql, {
          attemptId: "write-attempt",
          runId: "orch-write",
          threadId: "shared-agent-thread",
          ordinal: 1,
        });
        yield* insertProjectionAttempt(sql, {
          attemptId: "old-attempt",
          runId: "orch-old",
          threadId: "shared-agent-thread",
          ordinal: 1,
        });
        yield* insertProjectionAttempt(sql, {
          attemptId: "later-attempt",
          runId: "orch-later",
          threadId: "shared-agent-thread",
          ordinal: 1,
        });
        yield* insertProjectionTurn(sql, {
          turnId: "old-turn",
          attemptId: "old-attempt",
          threadId: "shared-agent-thread",
          ordinal: 1,
          usage: usage(999, 999),
        });
        yield* insertProjectionTurn(sql, {
          turnId: "plan-turn-1",
          attemptId: "plan-attempt-1",
          threadId: "shared-agent-thread",
          ordinal: 2,
          model: "claude-actual",
          usage: first,
        });
        yield* insertProjectionTurn(sql, {
          turnId: "plan-turn-2",
          attemptId: "plan-attempt-1",
          threadId: "shared-agent-thread",
          ordinal: 3,
          model: "claude-actual",
          usage: second,
        });
        yield* insertProjectionTurn(sql, {
          turnId: "plan-turn-3",
          attemptId: "plan-attempt-2",
          threadId: "shared-agent-thread",
          ordinal: 4,
          model: "claude-actual",
          usage: third,
        });
        yield* insertProjectionTurn(sql, {
          turnId: "write-turn-1",
          attemptId: "write-attempt",
          threadId: "shared-agent-thread",
          ordinal: 5,
          usage: { ...fourth, hasSubagents: true },
        });
        yield* insertProjectionTurn(sql, {
          turnId: "later-turn",
          attemptId: "later-attempt",
          threadId: "shared-agent-thread",
          ordinal: 6,
          usage: usage(888, 888),
        });

        const result = yield* WorkflowStudioStore.readInspection("r-usage");
        assert.deepStrictEqual(result.inspection?.agentUsage, [
          { step: "plan", model: "claude-actual", turns: [first, second, third] },
          {
            step: "write",
            model: "gpt-selected",
            turns: [{ ...fourth, hasSubagents: true }],
          },
        ]);
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("inspection leaves agent usage out when a step's provider usage is missing", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun(sql, {
          runId: "r-no-usage",
          workflow: "deploy",
          title: "No usage",
          status: "completed",
          startedAt: "2026-01-02T00:00:00.000Z",
          endedAt: "2026-01-02T00:05:00.000Z",
        });
        yield* insertStudioRun(sql, { runId: "r-no-usage", origin: "studio" });
        yield* insertStep(sql, {
          runId: "r-no-usage",
          name: "untracked",
          kind: "agent",
          status: "completed",
          threadId: "no-usage-thread",
          turnId: "orch-no-usage",
          startedAt: "2026-01-02T00:01:00.000Z",
        });
        yield* insertStep(sql, {
          runId: "r-no-usage",
          name: "no-attempt",
          kind: "agent",
          status: "completed",
          threadId: "no-usage-thread",
          turnId: "orch-no-attempt",
          startedAt: "2026-01-02T00:02:00.000Z",
        });
        yield* insertStep(sql, {
          runId: "r-no-usage",
          name: "no-turn",
          kind: "agent",
          status: "completed",
          threadId: "no-usage-thread",
          startedAt: "2026-01-02T00:03:00.000Z",
        });
        yield* insertProjectionRun(sql, {
          runId: "orch-no-usage",
          threadId: "no-usage-thread",
          model: "gpt-without-usage",
        });
        yield* insertProjectionAttempt(sql, {
          attemptId: "no-usage-attempt",
          runId: "orch-no-usage",
          threadId: "no-usage-thread",
        });
        yield* insertProjectionTurn(sql, {
          turnId: "no-usage-turn",
          attemptId: "no-usage-attempt",
          threadId: "no-usage-thread",
        });

        const result = yield* WorkflowStudioStore.readInspection("r-no-usage");
        assert.deepStrictEqual(result.inspection, {
          origin: "studio",
          logs: [],
        });
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("search finds results, agent output, logs, errors, questions and thread history", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun(sql, {
          runId: "r1",
          workflow: "fix-lint",
          title: "Fix the lint errors",
          status: "failed",
          detail: "step write failed",
          result: { summary: "fixed 3 files" },
          input: { token: "secret-input" },
          startedAt: "2026-01-02T00:00:00.000Z",
          endedAt: "2026-01-02T00:05:00.000Z",
        });
        yield* insertRun(sql, {
          runId: "r2",
          workflow: "deploy",
          title: "Deploy the site",
          status: "completed",
          result: { summary: "deployed" },
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: "2026-01-01T00:05:00.000Z",
        });
        yield* insertStep(sql, {
          runId: "r1",
          name: "write",
          kind: "agent",
          status: "failed",
          detail: "ENOENT missing config",
          said: "rewrote the parser",
          result: { changed: true },
          threadId: "agent-thread-1",
          startedAt: "2026-01-02T00:01:00.000Z",
        });
        yield* insertStep(sql, {
          runId: "r2",
          name: "publish",
          kind: "agent",
          status: "completed",
          said: "other thread chatter",
          threadId: "agent-thread-2",
          startedAt: "2026-01-01T00:01:00.000Z",
        });
        yield* sql`
          INSERT INTO workflow_waits (
            run_id, name, workflow, token, schema_json, request_json, opened_at
          ) VALUES (
            'r1', 'approve', 'fix-lint', 'tok', '{}',
            '{"title":"Approve the merge?","kind":"approval"}',
            '2026-01-02T00:02:00.000Z'
          )
        `.pipe(Effect.orDie);
        yield* sql`INSERT INTO workflow_run_logs (run_id, at, message)
          VALUES ('r1', '2026-01-02T00:03:00.000Z', 'Scanned 12 files')`.pipe(Effect.orDie);
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES
            ('m1', 'agent-thread-1', 'assistant', 0, '2026-01-02T00:01:00.000Z',
             '2026-01-02T00:01:00.000Z', '{"text":"the legacy parser had a bug"}'),
            ('m2', 'agent-thread-2', 'assistant', 0, '2026-01-01T00:01:00.000Z',
             '2026-01-01T00:01:00.000Z', '{"text":"other thread chatter"}')
        `.pipe(Effect.orDie);

        const ids = (result: WorkflowStudioResult) => (result.runs ?? []).map((run) => run.runId);
        for (const query of [
          "legacy parser",
          "Scanned 12",
          "missing config",
          "Approve the merge",
          "rewrote the parser",
          "fixed 3 files",
          "step write failed",
        ]) {
          assert.deepStrictEqual(ids(yield* WorkflowStudioStore.searchStudioRuns(query)), ["r1"]);
        }
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.searchStudioRuns("other thread")), [
          "r2",
        ]);
        // Inputs are neither searched nor returned.
        assert.deepStrictEqual(
          ids(yield* WorkflowStudioStore.searchStudioRuns("secret-input")),
          [],
        );
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.searchStudioRuns("%")), []);
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.searchStudioRuns("   ")), []);

        const both = yield* WorkflowStudioStore.searchStudioRuns("the");
        assert.deepStrictEqual(ids(both), ["r1", "r2"]);
        for (const run of both.runs ?? []) assert.isFalse("input" in run);
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("search reads workflow threads before bounding and keeps newest deduplicated runs", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun(sql, {
          runId: "r-thread",
          workflow: "fix-lint",
          title: "Fix the lint errors",
          status: "completed",
          startedAt: "2026-01-02T00:00:00.000Z",
          endedAt: "2026-01-02T00:05:00.000Z",
        });
        yield* insertStep(sql, {
          runId: "r-thread",
          name: "write",
          kind: "agent",
          status: "completed",
          threadId: "wf-thread-1",
          startedAt: "2026-01-02T00:01:00.000Z",
        });
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (
            'wf-message', 'wf-thread-1', 'assistant', 0,
            '2026-01-02T00:01:00.000Z', '2026-01-02T00:01:00.000Z',
            '{"text":"the workflow thread needle"}'
          )
        `.pipe(Effect.orDie);
        yield* sql`
          WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 520)
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json
          )
          SELECT 'unrelated-' || value, 'chat-' || (value % 23), 'assistant', 0,
            '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z',
            '{"text":"unrelated needle chatter"}'
          FROM n
        `.pipe(Effect.orDie);
        yield* insertRun(sql, {
          runId: "r-crowd-new",
          workflow: "deploy",
          title: "Newest crowd",
          status: "completed",
          startedAt: "2026-01-03T00:00:00.000Z",
          endedAt: "2026-01-03T00:05:00.000Z",
        });
        yield* insertRun(sql, {
          runId: "r-crowd-old",
          workflow: "deploy",
          title: "Older crowd",
          status: "completed",
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: "2026-01-01T00:05:00.000Z",
        });
        yield* sql`
          WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 220)
          INSERT INTO workflow_run_logs (run_id, at, message)
          SELECT 'r-crowd-new', '2026-01-03T00:01:00.000Z', 'crowd marker' FROM n
        `.pipe(Effect.orDie);
        yield* sql`INSERT INTO workflow_run_logs (run_id, at, message)
          VALUES ('r-crowd-old', '2026-01-01T00:01:00.000Z', 'crowd marker')`.pipe(Effect.orDie);
        for (let index = 0; index < 45; index += 1) {
          const minute = String(index).padStart(2, "0");
          yield* insertRun(sql, {
            runId: `cap-${String(index).padStart(2, "0")}`,
            workflow: "deploy",
            title: `Cap marker ${index}`,
            status: "completed",
            startedAt: `2026-02-01T00:${minute}:00.000Z`,
            endedAt: `2026-02-01T00:${minute}:05.000Z`,
          });
        }

        const ids = (result: WorkflowStudioResult) => (result.runs ?? []).map((run) => run.runId);
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.searchStudioRuns("needle")), [
          "r-thread",
        ]);
        assert.deepStrictEqual(
          ids(yield* WorkflowStudioStore.searchStudioRuns("unrelated needle")),
          [],
        );
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.searchStudioRuns("crowd marker")), [
          "r-crowd-new",
          "r-crowd-old",
        ]);
        const capped = ids(yield* WorkflowStudioStore.searchStudioRuns("cap marker"));
        assert.equal(capped.length, 40);
        assert.equal(capped[0], "cap-44");
        assert.equal(capped.at(-1), "cap-05");
        assert.equal(new Set(capped).size, 40);
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("pruning a run removes its studio rows, phases and logs", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        for (const [runId, suffix] of [
          ["keep", "kept"],
          ["prune", "pruned"],
        ] as const) {
          yield* insertRun(sql, {
            runId,
            workflow: "deploy",
            title: `Run ${suffix}`,
            status: "completed",
            startedAt: "2026-01-02T00:00:00.000Z",
            endedAt: "2026-01-02T00:05:00.000Z",
          });
          yield* insertStudioRun(sql, {
            runId,
            origin: "thread",
            threadId: `origin-${suffix}`,
          });
          yield* insertStepPhase(sql, runId, "write", "apply");
          yield* sql`INSERT INTO workflow_run_logs (run_id, at, message)
            VALUES (${runId}, '2026-01-02T00:01:00.000Z', ${`${suffix} journal entry`})`.pipe(
            Effect.orDie,
          );
        }
        yield* sql`DELETE FROM workflow_runs WHERE run_id = 'prune'`.pipe(Effect.orDie);
        const studio = yield* sql<{ readonly run_id: string }>`
          SELECT run_id FROM workflow_studio_runs ORDER BY run_id
        `.pipe(Effect.orDie);
        const phases = yield* sql<{ readonly run_id: string }>`
          SELECT run_id FROM workflow_step_phases ORDER BY run_id
        `.pipe(Effect.orDie);
        const logs = yield* sql<{ readonly run_id: string }>`
          SELECT run_id FROM workflow_run_logs ORDER BY run_id
        `.pipe(Effect.orDie);
        assert.deepStrictEqual(
          studio.map((row) => row.run_id),
          ["keep"],
        );
        assert.deepStrictEqual(
          phases.map((row) => row.run_id),
          ["keep"],
        );
        assert.deepStrictEqual(
          logs.map((row) => row.run_id),
          ["keep"],
        );
        const ids = (result: WorkflowStudioResult) => (result.runs ?? []).map((run) => run.runId);
        assert.deepStrictEqual(
          ids(yield* WorkflowStudioStore.searchStudioRuns("pruned journal")),
          [],
        );
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.searchStudioRuns("kept journal")), [
          "keep",
        ]);
        assert.deepStrictEqual(
          ids(yield* WorkflowStudioStore.threadStudioRuns("origin-pruned")),
          [],
        );
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("search and thread lists read run rows and previews without loading each run", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    const reads = { get: 0 };
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun(sql, {
          runId: "preview-run",
          workflow: "release",
          title: "Batched preview run",
          status: "completed",
          detail: "shipped it",
          result: { summary: "full result" },
          startedAt: "2026-01-02T00:00:00.000Z",
          endedAt: "2026-01-02T00:05:00.000Z",
        });
        yield* insertStudioRun(sql, {
          runId: "preview-run",
          origin: "thread",
          threadId: "origin-preview",
        });
        yield* sql`INSERT INTO workflow_run_result_previews (run_id, preview_json)
          VALUES ('preview-run', '{"summary":"preview"}')`.pipe(Effect.orDie);
        yield* sql`
          UPDATE workflow_runs
          SET tags_json = '["ops","release"]',
              subject_json = '{"kind":"thread","key":"thread-1","address":"thread-1","title":"Release","url":null}'
          WHERE run_id = 'preview-run'
        `.pipe(Effect.orDie);

        const searched = yield* WorkflowStudioStore.searchStudioRuns("batched preview");
        assert.equal(reads.get, 0);
        assert.equal(searched.runs?.length, 1);
        const run = searched.runs![0]!;
        assert.equal(run.runId, "preview-run");
        assert.equal(run.status, "completed");
        assert.equal(run.detail, "shipped it");
        assert.deepStrictEqual(run.result, { summary: "preview" });
        assert.deepStrictEqual(run.tags, ["ops", "release"]);
        assert.deepStrictEqual(run.subject, {
          kind: "thread",
          key: "thread-1",
          address: "thread-1",
          title: "Release",
          url: null,
        });
        assert.equal(run.startedAt, "2026-01-02T00:00:00.000Z");
        assert.equal(run.endedAt, "2026-01-02T00:05:00.000Z");

        const thread = yield* WorkflowStudioStore.threadStudioRuns("origin-preview");
        assert.equal(reads.get, 0);
        assert.deepStrictEqual(
          (thread.runs ?? []).map((entry) => entry.runId),
          ["preview-run"],
        );
      }),
      stack(file, [], new Map<string, string>(), new Set(), reads),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.effect(
  "studio search and thread lists recover legacy result previews and repair the cache",
  () =>
    Effect.gen(function* () {
      const file = yield* databaseFile();
      const reads = { get: 0 };
      yield* Effect.provide(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const longText = "证据".repeat(900);
          yield* insertRun(sql, {
            runId: "legacy-preview",
            workflow: "upstream-port",
            title: "Recover legacy preview",
            status: "completed",
            result: {
              workflow: "upstream-port",
              status: "release-preflight-blocked",
              stage: "release-preflight",
              reason: "预检失败",
              report: longText,
              deferred: [{ upstream: "dsh", id: "x", reason: "optional" }],
              evidence: [longText],
            },
            startedAt: "2026-01-03T00:00:00.000Z",
            endedAt: "2026-01-03T00:05:00.000Z",
          });
          yield* insertStudioRun(sql, {
            runId: "legacy-preview",
            origin: "thread",
            threadId: "origin-legacy-preview",
          });
          const setLegacy = () =>
            sql`
            INSERT INTO workflow_run_result_previews (run_id, preview_json)
            VALUES ('legacy-preview', '{"workflow":"upstream-port"}')
            ON CONFLICT (run_id) DO UPDATE SET preview_json = excluded.preview_json
          `.pipe(Effect.orDie);
          const cached = () =>
            Effect.map(
              sql<{ readonly preview_json: string }>`
              SELECT preview_json FROM workflow_run_result_previews
              WHERE run_id = 'legacy-preview'
            `.pipe(Effect.orDie),
              (rows) => JSON.parse(rows[0]?.preview_json ?? "null"),
            );
          const expected = {
            workflow: "upstream-port",
            status: "release-preflight-blocked",
            stage: "release-preflight",
            reason: "预检失败",
            deferred: 1,
          };

          yield* setLegacy();
          const searched = yield* WorkflowStudioStore.searchStudioRuns("recover legacy");
          assert.equal(reads.get, 0);
          assert.equal(searched.runs?.length, 1);
          assert.deepStrictEqual(searched.runs?.[0]?.result, expected);
          assert.deepStrictEqual(yield* cached(), expected);

          yield* setLegacy();
          const thread = yield* WorkflowStudioStore.threadStudioRuns("origin-legacy-preview");
          assert.equal(reads.get, 0);
          assert.equal(thread.runs?.length, 1);
          assert.deepStrictEqual(thread.runs?.[0]?.result, expected);
          assert.deepStrictEqual(yield* cached(), expected);
        }),
        stack(file, [], new Map<string, string>(), new Set(), reads),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a thread lists the runs it started and the runs its agent steps ran in", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun(sql, {
          runId: "r1",
          workflow: "fix-lint",
          title: "Fix the lint errors",
          status: "completed",
          startedAt: "2026-01-02T00:00:00.000Z",
          endedAt: "2026-01-02T00:05:00.000Z",
        });
        yield* insertRun(sql, {
          runId: "r2",
          workflow: "deploy",
          title: "Deploy the site",
          status: "completed",
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: "2026-01-01T00:05:00.000Z",
        });
        yield* insertStep(sql, {
          runId: "r2",
          name: "publish",
          kind: "agent",
          status: "completed",
          threadId: "agent-thread-1",
          startedAt: "2026-01-01T00:01:00.000Z",
        });
        yield* insertStudioRun(sql, {
          runId: "r1",
          origin: "thread",
          threadId: "chat-thread-1",
        });
        const ids = (result: WorkflowStudioResult) => (result.runs ?? []).map((run) => run.runId);
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.threadStudioRuns("chat-thread-1")), [
          "r1",
        ]);
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.threadStudioRuns("agent-thread-1")), [
          "r2",
        ]);
        assert.deepStrictEqual(ids(yield* WorkflowStudioStore.threadStudioRuns("elsewhere")), []);
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "thread history skips a stored archive before its window and keeps a restored or cancelled run",
  () =>
    Effect.gen(function* () {
      const file = yield* databaseFile();
      yield* Effect.provide(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const threadId = "history-thread";
          const historyWindow = 50;
          const archiveOf = (status: string, pauses: number, updatedAt: string) =>
            `ui/archive/${status}/${pauses}/${updatedAt}`;
          const markNames = (runId: string) =>
            sql<{ readonly name: string }>`
              SELECT name FROM workflow_marks WHERE run_id = ${runId} ORDER BY name
            `.pipe(
              Effect.orDie,
              Effect.map((rows) => rows.map((row) => row.name)),
            );
          const storedUpdatedAt = (runId: string) =>
            sql<{ readonly updated_at: string }>`
              SELECT updated_at FROM workflow_runs WHERE run_id = ${runId}
            `.pipe(
              Effect.orDie,
              Effect.map((rows) => rows[0]?.updated_at),
            );

          const rawEnded = "2026-02-28T00:05:00.000Z";
          const staleEnded = "2026-02-01T00:05:00.000Z";
          const archivedEnded = "2026-02-15T00:05:00.000Z";
          const archivedMark = archiveOf("cancelled", 0, archivedEnded);
          const hiddenEnded = "2026-05-01T00:05:00.000Z";
          const place = (
            runId: string,
            via: "origin" | "step" | "both",
            endedAt: string,
            marks: readonly string[] = [],
            title = runId,
          ) =>
            Effect.gen(function* () {
              const status =
                marks.length || runId.startsWith("cancelled-") ? "cancelled" : "completed";
              const fields = { runId, startedAt: endedAt, endedAt, status };
              yield* insertRun(sql, { ...fields, workflow: "deploy", title });
              if (via !== "step")
                yield* insertStudioRun(sql, { runId, origin: "thread", threadId });
              if (via !== "origin")
                yield* insertStep(sql, { ...fields, threadId, kind: "agent", name: "publish" });
              for (const mark of marks) {
                yield* sql`INSERT INTO workflow_marks (run_id, name, count) VALUES (${runId}, ${mark}, 1)`.pipe(
                  Effect.orDie,
                );
              }
            });
          for (let i = 0; i < historyWindow; i++) {
            const minute = String(i).padStart(2, "0");
            const ended = `2026-04-01T01:${minute}:30.000Z`;
            const marks = [archiveOf("cancelled", 0, ended)];
            yield* place(`origin-archived-${minute}`, "origin", ended, marks);
            yield* place(
              `step-archived-${minute}`,
              "step",
              ended,
              marks,
              `Step archive filler ${minute}`,
            );
          }
          yield* place("cancelled-raw", "origin", rawEnded);
          yield* place("cancelled-stale", "origin", staleEnded, [
            "ui/archive",
            archiveOf("cancelled", 0, "2025-06-01T00:00:00.000Z"),
            archiveOf("cancelled", 3, staleEnded),
            archiveOf("paused", 1, "2025-05-01T00:00:00.000Z"),
          ]);
          yield* place(
            "cancelled-archived",
            "both",
            archivedEnded,
            [archivedMark],
            "Cancelled stored-archive-cancel",
          );
          yield* place("both-ways", "both", "2026-02-20T00:05:00.000Z");
          yield* place("both-archived", "both", hiddenEnded, [
            archiveOf("cancelled", 0, hiddenEnded),
          ]);
          yield* place("origin-kept", "origin", "2026-01-01T00:05:00.000Z");
          yield* place("step-kept", "step", "2026-01-02T00:05:00.000Z");

          const ids = (result: WorkflowStudioResult) => (result.runs ?? []).map((run) => run.runId);
          const visible = [
            "cancelled-raw",
            "both-ways",
            "cancelled-stale",
            "step-kept",
            "origin-kept",
          ];
          const archivedMarks = yield* markNames("cancelled-archived");
          const staleMarks = yield* markNames("cancelled-stale");
          const archivedUpdatedAt = yield* storedUpdatedAt("cancelled-archived");
          const history = yield* WorkflowStudioStore.threadStudioRuns(threadId);
          assert.deepStrictEqual(ids(history), visible);
          assert.deepStrictEqual(yield* markNames("cancelled-archived"), archivedMarks);
          assert.equal(yield* storedUpdatedAt("cancelled-archived"), archivedUpdatedAt);
          const raw = history.runs?.find((run) => run.runId === "cancelled-raw");
          assert.equal(raw?.status, "cancelled");
          assert.equal(raw?.result, null);
          assert.equal(raw?.endedAt, rawEnded);
          assert.equal(raw?.updatedAt, rawEnded);
          assert.notEqual(raw?.archived, true);
          const stale = history.runs?.find((run) => run.runId === "cancelled-stale");
          assert.equal(stale?.status, "cancelled");
          assert.equal(stale?.result, null);
          assert.equal(stale?.endedAt, staleEnded);
          assert.notEqual(stale?.archived, true);
          assert.deepStrictEqual(
            ids(yield* WorkflowStudioStore.searchStudioRuns("stored-archive-cancel")),
            ["cancelled-archived"],
          );
          const searchedFillers = ids(
            yield* WorkflowStudioStore.searchStudioRuns("Step archive filler"),
          );
          assert.equal(searchedFillers.length, 40);
          assert.equal(
            searchedFillers[0],
            `step-archived-${String(historyWindow - 1).padStart(2, "0")}`,
          );
          assert.equal(searchedFillers.includes("cancelled-raw"), false);

          yield* sql`
            DELETE FROM workflow_marks
            WHERE run_id = 'cancelled-archived' AND name = ${archivedMark}
          `.pipe(Effect.orDie);
          const restored = yield* WorkflowStudioStore.threadStudioRuns(threadId);
          assert.deepStrictEqual(ids(restored), [
            "cancelled-raw",
            "both-ways",
            "cancelled-archived",
            "cancelled-stale",
            "step-kept",
            "origin-kept",
          ]);
          const returned = restored.runs?.find((run) => run.runId === "cancelled-archived");
          assert.equal(returned?.status, "cancelled");
          assert.equal(returned?.result, null);
          assert.equal(returned?.endedAt, archivedEnded);
          assert.equal(returned?.updatedAt, archivedEnded);
          assert.notEqual(returned?.archived, true);
          assert.deepStrictEqual(yield* markNames("cancelled-stale"), staleMarks);
          assert.deepStrictEqual(
            ids(yield* WorkflowStudioStore.searchStudioRuns("stored-archive-cancel")),
            ["cancelled-archived"],
          );
        }),
        stack(file, [], new Map<string, string>()),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps the studio's tables and a trigger switch pinned to its fingerprint", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const tables = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (
            'workflow_project_files', 'workflow_run_logs', 'workflow_step_phases',
            'workflow_studio_runs', 'workflow_trigger_controls'
          ) ORDER BY name
        `.pipe(Effect.orDie);
        assert.deepStrictEqual(
          tables.map((table) => table.name),
          [
            "workflow_project_files",
            "workflow_run_logs",
            "workflow_step_phases",
            "workflow_studio_runs",
            "workflow_trigger_controls",
          ],
        );
        yield* WorkflowStudioStore.saveTriggerControl({
          workflow: "greet",
          fingerprint: "fp-1",
          enabled: true,
          nextAt: "2026-01-02T00:00:00.000Z",
        });
        const enabled = yield* WorkflowStudioStore.triggerControl("greet");
        assert.equal(enabled?.fingerprint, "fp-1");
        assert.equal(Number(enabled?.enabled), 1);
        assert.equal(enabled?.next_at, "2026-01-02T00:00:00.000Z");
        yield* WorkflowStudioStore.saveTriggerControl({
          workflow: "greet",
          fingerprint: "fp-2",
          enabled: false,
        });
        const disabled = yield* WorkflowStudioStore.triggerControl("greet");
        assert.equal(disabled?.fingerprint, "fp-2");
        assert.equal(Number(disabled?.enabled), 0);
        assert.equal(disabled?.next_at, null);
        assert.isUndefined(yield* WorkflowStudioStore.triggerControl("absent"));
      }),
      stack(file, [], new Map<string, string>()),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("delivers a completed opted-in run's report once to its thread across restarts", () =>
  Effect.gen(function* () {
    const file = yield* databaseFile();
    const sent: Array<SentMessage> = [];
    const shells = new Map([
      ["chat-1", "project-1"],
      ["chat-2", "project-2"],
      ["chat-archived", "project-1"],
    ]);
    const archived = new Set(["chat-archived"]);
    yield* Effect.provide(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun(sql, {
          runId: "c1",
          workflow: "fix-lint",
          title: "Fix the lint errors",
          status: "completed",
          result: { summary: "all green" },
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: "2026-01-01T00:05:00.000Z",
        });
        yield* insertRun(sql, {
          runId: "c2",
          workflow: "deploy",
          title: "Deploy the site",
          status: "completed",
          result: "shipped",
          startedAt: "2026-01-02T00:00:00.000Z",
          endedAt: "2026-01-02T00:05:00.000Z",
        });
        yield* insertRun(sql, {
          runId: "x1",
          workflow: "fix-lint",
          title: "Cancelled run",
          status: "cancelled",
          startedAt: "2026-01-03T00:00:00.000Z",
          endedAt: "2026-01-03T00:01:00.000Z",
        });
        yield* insertRun(sql, {
          runId: "s1",
          workflow: "fix-lint",
          title: "Stopped run",
          status: "stopped",
          startedAt: "2026-01-03T00:00:00.000Z",
          endedAt: "2026-01-03T00:01:00.000Z",
        });
        yield* insertStudioRun(sql, {
          runId: "c1",
          origin: "thread",
          threadId: "chat-1",
          wake: true,
        });
        yield* insertStudioRun(sql, {
          runId: "c2",
          origin: "thread",
          threadId: "chat-2",
          wake: true,
        });
        yield* insertStudioRun(sql, {
          runId: "x1",
          origin: "thread",
          threadId: "chat-1",
          wake: true,
        });
        yield* insertStudioRun(sql, {
          runId: "s1",
          origin: "thread",
          threadId: "chat-1",
          wake: true,
        });
        // A completed run with no opt-in and one with no thread are left alone.
        yield* insertRun(sql, {
          runId: "n1",
          workflow: "deploy",
          title: "No opt in",
          status: "completed",
          startedAt: "2026-01-04T00:00:00.000Z",
          endedAt: "2026-01-04T00:05:00.000Z",
        });
        yield* insertStudioRun(sql, {
          runId: "n1",
          origin: "thread",
          threadId: "chat-1",
          wake: false,
        });
        yield* insertRun(sql, {
          runId: "n2",
          workflow: "deploy",
          title: "No thread",
          status: "completed",
          startedAt: "2026-01-05T00:00:00.000Z",
          endedAt: "2026-01-05T00:05:00.000Z",
        });
        yield* insertStudioRun(sql, { runId: "n2", origin: "studio", wake: true });
        // Threads that vanished or were archived are not woken, and their report is not retried.
        for (const [runId, threadId] of [
          ["gone", "chat-gone"],
          ["archived", "chat-archived"],
        ] as const) {
          yield* insertRun(sql, {
            runId,
            workflow: "deploy",
            title: "Away",
            status: "completed",
            startedAt: "2026-01-06T00:00:00.000Z",
            endedAt: "2026-01-06T00:05:00.000Z",
          });
          yield* insertStudioRun(sql, {
            runId,
            origin: "thread",
            threadId,
            wake: true,
          });
        }

        yield* WorkflowStudioStore.deliverStudioReports;
        yield* WorkflowStudioStore.deliverStudioReports;
        assert.deepStrictEqual(
          sent.map((message) => [message.commandId, message.threadId, message.mode]),
          [
            ["workflow-studio-report:c1", "chat-1", "queue"],
            ["workflow-studio-report:c2", "chat-2", "queue"],
          ],
        );
        assert.include(sent[0]!.text, "all green");
        assert.include(sent[0]!.text, "c1");
        assert.equal(sent[0]!.projectId, "project-1");
        assert.equal(sent[0]!.createdBy, "system");
        assert.equal(sent[0]!.creationSource, "server");
        // Pretend the server died after sending but before recording it.
        yield* sql`UPDATE workflow_studio_runs SET delivered = 0 WHERE run_id = 'c1'`.pipe(
          Effect.orDie,
        );
      }),
      stack(file, sent, shells, archived),
    );

    yield* Effect.provide(
      Effect.gen(function* () {
        yield* WorkflowStudioStore.deliverStudioReports;
        yield* WorkflowStudioStore.deliverStudioReports;
        assert.equal(sent.length, 2);
        const sql = yield* SqlClient.SqlClient;
        const delivered = yield* sql<{
          readonly run_id: string;
          readonly delivered: number | bigint;
        }>`SELECT run_id, delivered FROM workflow_studio_runs ORDER BY run_id`.pipe(Effect.orDie);
        assert.deepStrictEqual(
          delivered.map((row) => ({ run_id: row.run_id, delivered: Number(row.delivered) })),
          [
            { run_id: "archived", delivered: 1 },
            { run_id: "c1", delivered: 1 },
            { run_id: "c2", delivered: 1 },
            { run_id: "gone", delivered: 1 },
            { run_id: "n1", delivered: 0 },
            { run_id: "n2", delivered: 0 },
            { run_id: "s1", delivered: 0 },
            { run_id: "x1", delivered: 0 },
          ],
        );
      }),
      stack(file, sent, shells, archived),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
