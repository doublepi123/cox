import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { readCaptureTurns } from "./captureTurns.ts";

const projectId = ProjectId.make("project:capture");
const otherProjectId = ProjectId.make("project:other");
const T0 = "2026-12-20T10:00:00.000Z";

type JsonObject = Record<string, unknown>;

type ThreadInput = {
  readonly id: string;
  readonly projectId?: ProjectId | undefined;
  readonly payload?: JsonObject | undefined;
  readonly lineage?: JsonObject | undefined;
};

function threadPayload(input: ThreadInput): JsonObject {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.id,
    projectId: input.projectId ?? projectId,
    title: `Thread ${input.id}`,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.id,
      ...input.lineage,
    },
    forkedFrom: null,
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...input.payload,
  };
}

function insertThread(
  sql: SqlClient.SqlClient,
  input: ThreadInput,
): Effect.Effect<unknown, SqlError.SqlError> {
  const payload = threadPayload(input);
  return sql`
    INSERT OR IGNORE INTO orchestration_v2_projection_threads (
      thread_id,
      project_id,
      title,
      default_provider,
      runtime_mode,
      interaction_mode,
      active_provider_thread_id,
      created_at,
      updated_at,
      archived_at,
      deleted_at,
      payload_json
    ) VALUES (
      ${input.id},
      ${input.projectId ?? projectId},
      ${String(payload.title)},
      'codex',
      'full-access',
      'default',
      NULL,
      ${T0},
      ${T0},
      ${typeof payload.archivedAt === "string" ? payload.archivedAt : null},
      ${typeof payload.deletedAt === "string" ? payload.deletedAt : null},
      ${JSON.stringify(payload)}
    )
  `;
}

function runPayload(
  id: string,
  threadId: string,
  userMessageId: string,
  ordinal: number,
  at: string,
  completedAt: string | null,
  overrides: JsonObject,
): JsonObject {
  return {
    id,
    threadId,
    ordinal,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    providerThreadId: null,
    userMessageId,
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: at,
    startedAt: at,
    completedAt: completedAt === null ? null : completedAt,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  };
}

function insertRun(
  sql: SqlClient.SqlClient,
  input: {
    readonly id: string;
    readonly threadId: string;
    readonly userMessageId: string;
    readonly ordinal: number;
    readonly at: string;
    readonly requestedAt?: string | undefined;
    readonly completedAt?: string | null | undefined;
    readonly status?: string | undefined;
    readonly overrides?: JsonObject | undefined;
  },
): Effect.Effect<unknown, SqlError.SqlError> {
  const requestedAt = input.requestedAt ?? input.at;
  const completedAt = input.completedAt === undefined ? input.at : input.completedAt;
  const status = input.status ?? "completed";
  const payload = runPayload(
    input.id,
    input.threadId,
    input.userMessageId,
    input.ordinal,
    requestedAt,
    completedAt,
    { status, ...input.overrides },
  );
  return sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id,
      thread_id,
      ordinal,
      provider,
      provider_thread_id,
      status,
      requested_at,
      completed_at,
      payload_json
    ) VALUES (
      ${input.id},
      ${input.threadId},
      ${input.ordinal},
      'codex',
      NULL,
      ${status},
      ${requestedAt},
      ${completedAt},
      ${JSON.stringify(payload)}
    )
  `;
}

function messagePayload(
  input: {
    readonly id: string;
    readonly threadId: string;
    readonly runId: string;
    readonly role: "user" | "assistant" | "system";
    readonly text: string;
    readonly at: string;
    readonly streaming?: boolean | undefined;
    readonly overrides?: JsonObject | undefined;
  },
  overrides: JsonObject,
): JsonObject {
  return {
    createdBy: input.role === "user" ? "user" : "agent",
    creationSource: input.role === "user" ? "web" : "provider",
    id: input.id,
    threadId: input.threadId,
    runId: input.runId,
    nodeId: null,
    role: input.role,
    text: input.text,
    attachments: [],
    streaming: input.streaming ?? false,
    createdAt: input.at,
    updatedAt: input.at,
    ...overrides,
  };
}

function insertMessage(
  sql: SqlClient.SqlClient,
  input: {
    readonly id: string;
    readonly threadId: string;
    readonly runId: string;
    readonly role: "user" | "assistant" | "system";
    readonly text: string;
    readonly at: string;
    readonly streaming?: boolean | undefined;
    readonly overrides?: JsonObject | undefined;
    readonly ordinal?: number | undefined;
    readonly turnItem?: JsonObject | undefined;
    readonly turnItemPresent?: boolean | undefined;
  },
): Effect.Effect<unknown, SqlError.SqlError> {
  const payload = messagePayload(input, input.overrides ?? {});
  const messageInsert = sql`
    INSERT INTO orchestration_v2_projection_messages (
      message_id,
      thread_id,
      run_id,
      node_id,
      role,
      streaming,
      created_at,
      updated_at,
      payload_json
    ) VALUES (
      ${input.id},
      ${input.threadId},
      ${input.runId},
      NULL,
      ${input.role},
      ${input.streaming ? 1 : 0},
      ${input.at},
      ${input.at},
      ${JSON.stringify(payload)}
    )
  `;
  if (input.role !== "assistant" || input.turnItemPresent === false) return messageInsert;
  const turnItem = {
    id: `turn-item:${input.id}`,
    threadId: input.threadId,
    runId: input.runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal ?? 2,
    status: "completed",
    title: null,
    startedAt: input.at,
    completedAt: input.at,
    updatedAt: input.at,
    type: "assistant_message",
    messageId: input.id,
    text: input.text,
    streaming: input.streaming ?? false,
    ...input.turnItem,
  };
  return Effect.gen(function* () {
    yield* messageInsert;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id,
        thread_id,
        run_id,
        node_id,
        provider_thread_id,
        provider_turn_id,
        parent_item_id,
        ordinal,
        type,
        status,
        updated_at,
        payload_json,
        inline_work_output
      ) VALUES (
        ${String(turnItem.id)},
        ${input.threadId},
        ${input.runId},
        NULL,
        NULL,
        NULL,
        NULL,
        ${Number(turnItem.ordinal)},
        ${String(turnItem.type)},
        ${String(turnItem.status)},
        ${input.at},
        ${JSON.stringify(turnItem)},
        0
      )
    `;
  });
}

const seedTurn = Effect.fn(function* (input: {
  readonly threadId: string;
  readonly runId: string;
  readonly messageId: string;
  readonly ordinal?: number;
  readonly at: string;
  readonly completedAt?: string | null;
  readonly requestedAt?: string;
  readonly userAt?: string;
  readonly user?: string;
  readonly assistant?: string;
  readonly threadPayload?: JsonObject;
  readonly threadLineage?: JsonObject;
  readonly runOverrides?: JsonObject;
  readonly userOverrides?: JsonObject;
  readonly assistantOverrides?: JsonObject;
  readonly assistantTurnItem?: JsonObject;
  readonly assistantTurnItemPresent?: boolean;
  readonly status?: string;
  readonly assistantText?: string | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* insertThread(sql, {
    id: input.threadId,
    payload: input.threadPayload,
    lineage: input.threadLineage,
  });
  yield* insertRun(sql, {
    id: input.runId,
    threadId: input.threadId,
    userMessageId: input.messageId,
    ordinal: input.ordinal ?? 1,
    at: input.at,
    requestedAt: input.requestedAt ?? input.at,
    completedAt: input.completedAt === undefined ? input.at : input.completedAt,
    status: input.status,
    overrides: input.runOverrides,
  });
  const userText = input.user ?? `User ${input.runId}`;
  yield* insertMessage(sql, {
    id: input.messageId,
    threadId: input.threadId,
    runId: input.runId,
    role: "user",
    text: userText,
    at: input.userAt ?? input.at,
    overrides: input.userOverrides,
  });
  const assistantText =
    input.assistantText === undefined
      ? (input.assistant ?? `Assistant ${input.runId}`)
      : input.assistantText;
  if (assistantText !== null) {
    yield* insertMessage(sql, {
      id: `assistant:${input.runId}`,
      threadId: input.threadId,
      runId: input.runId,
      role: "assistant",
      text: assistantText,
      at: input.at,
      overrides: input.assistantOverrides,
      ordinal: (input.ordinal ?? 1) * 10 + 1,
      turnItem: input.assistantTurnItem,
      turnItemPresent: input.assistantTurnItemPresent,
    });
  }
});

it.effect(
  "filters private, automated, delegated, and archived conversations before returning turns",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO projection_projects ${sql.insert({
        project_id: projectId,
        title: "Capture project",
        workspace_root: "/tmp/capture",
        scripts_json: "[]",
        created_at: T0,
        updated_at: T0,
        deleted_at: null,
      })}`;
      const eligible = {
        threadId: "thread:eligible",
        runId: "run:eligible",
        messageId: "message:eligible",
        at: "2026-12-20T12:00:00.000Z",
        user: "Keep pnpm as the package manager.",
        assistant: "Use pnpm for this project.",
      };
      yield* seedTurn(eligible);
      const excluded = [
        {
          threadId: "thread:guest",
          runId: "run:guest",
          messageId: "message:guest",
          at: "2026-12-20T11:00:00.000Z",
          threadPayload: {
            guestShare: {
              id: "share",
              host: "h",
              createdAt: T0,
              expiresAt: T0,
              guestName: null,
              messages: [],
            },
          },
        },
        {
          threadId: "thread:delegated",
          runId: "run:delegated",
          messageId: "message:delegated",
          at: "2026-12-20T11:01:00.000Z",
          threadPayload: {
            delegatedFrom: { environmentId: "env", threadId: "thread:parent", title: "Parent" },
          },
        },
        {
          threadId: "thread:subagent",
          runId: "run:subagent",
          messageId: "message:subagent",
          at: "2026-12-20T11:02:00.000Z",
          threadLineage: { parentThreadId: "thread:parent", relationshipToParent: "subagent" },
        },
        {
          threadId: "thread:workflow",
          runId: "run:workflow",
          messageId: "message:workflow",
          at: "2026-12-20T11:03:00.000Z",
          threadPayload: {
            workflowRun: { environmentId: "env", runId: "workflow:run", workflow: "w", step: "s" },
          },
          threadLineage: { workflowStep: true },
        },
        {
          threadId: "thread:external",
          runId: "run:external",
          messageId: "message:external",
          at: "2026-12-20T11:04:00.000Z",
          threadPayload: { linkOrigin: { sessionId: "session", label: "Linked" } },
        },
        {
          threadId: "thread:fork",
          runId: "run:fork",
          messageId: "message:fork",
          at: "2026-12-20T11:05:00.000Z",
          threadPayload: {
            forkedFrom: { type: "run", threadId: "thread:eligible", runId: "run:eligible" },
          },
          threadLineage: { parentThreadId: "thread:eligible", relationshipToParent: "fork" },
        },
        {
          threadId: "thread:side",
          runId: "run:side",
          messageId: "message:side",
          at: "2026-12-20T11:06:00.000Z",
          threadLineage: { parentThreadId: "thread:eligible", sideChat: true },
        },
        {
          threadId: "thread:archived",
          runId: "run:archived",
          messageId: "message:archived",
          at: "2026-12-20T11:07:00.000Z",
          threadPayload: { archivedAt: "2026-12-20T11:30:00.000Z" },
        },
        {
          threadId: "thread:deleted",
          runId: "run:deleted",
          messageId: "message:deleted",
          at: "2026-12-20T11:08:00.000Z",
          threadPayload: { deletedAt: "2026-12-20T11:30:00.000Z" },
        },
        {
          threadId: "thread:imported",
          runId: "run:imported",
          messageId: "message:imported",
          at: "2026-12-20T11:09:00.000Z",
          threadPayload: { historyOrigin: "v1_import" },
        },
        {
          threadId: "thread:scheduled",
          runId: "run:scheduled",
          messageId: "message:scheduled",
          at: "2026-12-20T11:10:00.000Z",
          userOverrides: { scheduledTaskId: "task:1" },
        },
        {
          threadId: "thread:delegated-message",
          runId: "run:delegated-message",
          messageId: "message:delegated-message",
          at: "2026-12-20T11:11:00.000Z",
          userOverrides: { senderThreadId: "thread:agent" },
        },
        {
          threadId: "thread:workflow-script",
          runId: "run:workflow-script",
          messageId: "message:workflow-script",
          at: "2026-12-20T11:12:00.000Z",
          userOverrides: { workflowScript: true },
        },
        {
          threadId: "thread:context-guest",
          runId: "run:context-guest",
          messageId: "message:context-guest",
          at: "2026-12-20T11:13:00.000Z",
          userOverrides: {
            context: {
              version: 1,
              guest: { guestMessageId: "guest:1", name: "Guest", text: "hi" },
              records: [],
            },
          },
        },
        {
          threadId: "thread:context-workflow",
          runId: "run:context-workflow",
          messageId: "message:context-workflow",
          at: "2026-12-20T11:14:00.000Z",
          userOverrides: {
            context: { version: 1, nativeWorkflow: "omo-parallel", records: [] },
          },
        },
        {
          threadId: "thread:command",
          runId: "run:command",
          messageId: "message:command",
          at: "2026-12-20T11:15:00.000Z",
          user: "/goal fix tests",
        },
        {
          threadId: "thread:skill",
          runId: "run:skill",
          messageId: "message:skill",
          at: "2026-12-20T11:16:00.000Z",
          user: "$commit message",
        },
        {
          threadId: "thread:mcp",
          runId: "run:mcp",
          messageId: "message:mcp",
          at: "2026-12-20T11:17:00.000Z",
          userOverrides: { creationSource: "mcp" },
        },
        {
          threadId: "thread:agent",
          runId: "run:agent",
          messageId: "message:agent",
          at: "2026-12-20T11:18:00.000Z",
          userOverrides: { createdBy: "agent", creationSource: "provider" },
        },
        {
          threadId: "thread:attachments",
          runId: "run:attachments",
          messageId: "message:attachments",
          at: "2026-12-20T11:19:00.000Z",
          userOverrides: {
            attachments: [
              {
                id: "attachment:1",
                name: "image.png",
                mimeType: "image/png",
                sizeBytes: 10,
                type: "image",
              },
            ],
          },
        },
        {
          threadId: "thread:idle-compaction",
          runId: "run:idle-compaction",
          messageId: "message:idle-compaction",
          at: "2026-12-20T11:20:00.000Z",
          userOverrides: { idleCompaction: "onReturn" },
        },
        {
          threadId: "thread:no-assistant",
          runId: "run:no-assistant",
          messageId: "message:no-assistant",
          at: "2026-12-20T11:21:00.000Z",
          assistantText: null,
        },
        {
          threadId: "thread:failed",
          runId: "run:failed",
          messageId: "message:failed",
          at: "2026-12-20T11:22:00.000Z",
          status: "failed",
        },
      ] as const;
      for (const turn of excluded) yield* seedTurn(turn);

      const turns = yield* readCaptureTurns(
        projectId,
        { at: "2026-12-20T00:00:00.000Z", id: "" },
        "new",
      );
      expect(turns).toEqual([
        {
          at: eligible.at,
          id: eligible.runId,
          threadId: eligible.threadId,
          user: eligible.user,
          assistant: eligible.assistant,
        },
      ]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("pages with deterministic keyset ties and has no gaps across filtered batches", () =>
  Effect.gen(function* () {
    const turns = [
      ["thread:order-1", "run:b", "2026-12-20T10:00:00.000Z"],
      ["thread:order-2", "run:a", "2026-12-20T10:00:00.000Z"],
      ["thread:order-3", "run:c", "2026-12-20T10:01:00.000Z"],
      ["thread:order-4", "run:e", "2026-12-20T10:02:00.000Z"],
      ["thread:order-5", "run:d", "2026-12-20T10:02:00.000Z"],
      ["thread:order-6", "run:f", "2026-12-20T10:03:00.000Z"],
      ["thread:order-7", "run:g", "2026-12-20T10:04:05.000Z"],
    ] as const;
    for (const [threadId, runId, at] of turns) {
      yield* seedTurn({
        threadId,
        runId,
        messageId: `message:${runId}`,
        at,
        user: `User ${runId}`,
        assistant: `Assistant ${runId}`,
      });
    }
    for (let index = 0; index < 40; index += 1) {
      const n = String(index).padStart(2, "0");
      yield* seedTurn({
        threadId: `thread:filtered-${n}`,
        runId: `run:filtered-${n}`,
        messageId: `message:filtered-${n}`,
        at: `2026-12-20T10:04:10.${String(index).padStart(3, "0")}Z`,
        user: "/compact",
        assistant: `Assistant filtered ${n}`,
      });
    }
    yield* seedTurn({
      threadId: "thread:order-8",
      runId: "run:h",
      messageId: "message:run:h",
      at: "2026-12-20T10:05:00.000Z",
      user: "User run:h",
      assistant: "Assistant run:h",
    });

    const newFirst = yield* readCaptureTurns(
      projectId,
      { at: "2026-12-20T10:00:00.000Z", id: "" },
      "new",
    );
    expect(newFirst.map((turn) => turn.id)).toEqual(["run:a", "run:b", "run:c", "run:d", "run:e"]);
    expect(newFirst.map((turn) => turn.at)).toEqual([
      "2026-12-20T10:00:00.000Z",
      "2026-12-20T10:00:00.000Z",
      "2026-12-20T10:01:00.000Z",
      "2026-12-20T10:02:00.000Z",
      "2026-12-20T10:02:00.000Z",
    ]);
    const last = newFirst.at(-1)!;
    const newNext = yield* readCaptureTurns(projectId, { at: last.at, id: last.id }, "new");
    expect(newNext.map((turn) => turn.id)).toEqual(["run:f", "run:g", "run:h"]);
    expect(newNext[0]?.previous).toBeUndefined();
    expect(
      (yield* readCaptureTurns(projectId, { at: last.at, id: last.id }, "new")).map(
        (turn) => turn.id,
      ),
    ).toEqual(newNext.map((turn) => turn.id));

    const historyFirst = yield* readCaptureTurns(
      projectId,
      { at: "2026-12-20T12:00:00.000Z", id: "" },
      "history",
    );
    expect(historyFirst.map((turn) => turn.id)).toEqual([
      "run:h",
      "run:g",
      "run:f",
      "run:e",
      "run:d",
    ]);
    const oldest = historyFirst.at(-1)!;
    const historyNext = yield* readCaptureTurns(
      projectId,
      { at: oldest.at, id: oldest.id },
      "history",
    );
    expect(historyNext.map((turn) => turn.id)).toEqual(["run:c", "run:b", "run:a"]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "recovers the previous eligible same-thread pair for corrections and failed-then-success",
  () =>
    Effect.gen(function* () {
      yield* seedTurn({
        threadId: "thread:recover",
        runId: "run:recover-1",
        messageId: "message:recover-1",
        ordinal: 1,
        at: "2026-12-20T09:00:00.000Z",
        requestedAt: "2026-12-20T08:59:00.000Z",
        user: "Set up the build.",
        assistant: "The build works.",
      });
      yield* seedTurn({
        threadId: "thread:recover",
        runId: "run:recover-scheduled",
        messageId: "message:recover-scheduled",
        ordinal: 2,
        at: "2026-12-20T09:10:00.000Z",
        user: "Scheduled prompt",
        assistant: "Scheduled answer",
        userOverrides: { scheduledTaskId: "task:2" },
      });
      yield* seedTurn({
        threadId: "thread:recover",
        runId: "run:recover-failed",
        messageId: "message:recover-failed",
        ordinal: 3,
        at: "2026-12-20T09:20:00.000Z",
        user: "Fix the failing tests.",
        assistantText: "Partial failure text that must not be captured.",
        status: "failed",
      });
      yield* seedTurn({
        threadId: "thread:recover",
        runId: "run:recover-2",
        messageId: "message:recover-2",
        ordinal: 4,
        at: "2026-12-20T09:30:30.000Z",
        requestedAt: "2026-12-20T09:30:00.000Z",
        user: "Use pnpm and rerun the tests.",
        assistant: "Tests pass with pnpm.",
      });
      yield* seedTurn({
        threadId: "thread:previous-complete",
        runId: "run:previous-complete-1",
        messageId: "message:previous-complete-1",
        ordinal: 1,
        at: "2026-12-20T09:40:00.000Z",
        user: "Name the script lint.",
        assistant: "Named lint.",
      });
      yield* seedTurn({
        threadId: "thread:previous-complete",
        runId: "run:previous-complete-2",
        messageId: "message:previous-complete-2",
        ordinal: 2,
        at: "2026-12-20T09:50:00.000Z",
        user: "Rename the script to check.",
        assistant: "Renamed check.",
      });

      const result = yield* readCaptureTurns(
        projectId,
        { at: "2026-12-20T08:00:00.000Z", id: "" },
        "new",
      );
      expect(result.map((turn) => turn.id)).toEqual([
        "run:recover-1",
        "run:recover-2",
        "run:previous-complete-1",
        "run:previous-complete-2",
      ]);
      expect(result[0]?.previous).toBeUndefined();
      expect(result[1]?.previous).toEqual({
        at: "2026-12-20T09:20:00.000Z",
        user: "Fix the failing tests.",
        assistant: "",
        failed: true,
      });
      expect(result[3]?.previous).toEqual({
        at: "2026-12-20T09:40:00.000Z",
        user: "Name the script lint.",
        assistant: "Named lint.",
        failed: false,
      });
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "deduplicates per-run output to the final visible assistant message and ignores continuations",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertThread(sql, { id: "thread:dedup" });
      yield* insertRun(sql, {
        id: "run:dedup",
        threadId: "thread:dedup",
        userMessageId: "message:dedup",
        ordinal: 1,
        at: "2026-12-20T10:10:00.000Z",
        requestedAt: "2026-12-20T10:09:50.000Z",
      });
      yield* insertMessage(sql, {
        id: "message:dedup",
        threadId: "thread:dedup",
        runId: "run:dedup",
        role: "user",
        text: "Explain the release step.",
        at: "2026-12-20T10:10:00.000Z",
      });
      yield* insertMessage(sql, {
        id: "assistant:older",
        threadId: "thread:dedup",
        runId: "run:dedup",
        role: "assistant",
        text: "Older visible answer.",
        at: "2026-12-20T10:10:01.000Z",
        ordinal: 2,
        turnItem: { phase: "final_answer" },
      });
      yield* insertMessage(sql, {
        id: "assistant:final-a",
        threadId: "thread:dedup",
        runId: "run:dedup",
        role: "assistant",
        text: "Final visible answer A.",
        at: "2026-12-20T10:10:02.000Z",
        ordinal: 3,
        turnItem: { phase: "final_answer" },
      });
      yield* insertMessage(sql, {
        id: "assistant:final-b",
        threadId: "thread:dedup",
        runId: "run:dedup",
        role: "assistant",
        text: "Final visible answer B.",
        at: "2026-12-20T10:10:02.000Z",
        ordinal: 4,
        turnItem: { phase: "final_answer" },
      });
      yield* insertMessage(sql, {
        id: "assistant:commentary",
        threadId: "thread:dedup",
        runId: "run:dedup",
        role: "assistant",
        text: "Commentary must not be chosen.",
        at: "2026-12-20T10:10:03.000Z",
        ordinal: 5,
        turnItem: { phase: "commentary" },
      });
      yield* insertMessage(sql, {
        id: "assistant:streaming",
        threadId: "thread:dedup",
        runId: "run:dedup",
        role: "assistant",
        text: "Streaming hidden answer.",
        at: "2026-12-20T10:10:03.000Z",
        ordinal: 6,
        streaming: true,
        overrides: { streaming: true },
      });
      yield* insertMessage(sql, {
        id: "system:hidden",
        threadId: "thread:dedup",
        runId: "run:dedup",
        role: "system",
        text: "Hidden system answer.",
        at: "2026-12-20T10:10:04.000Z",
        overrides: { createdBy: "system", creationSource: "server" },
      });
      yield* seedTurn({
        threadId: "thread:commentary",
        runId: "run:commentary",
        messageId: "message:commentary",
        at: "2026-12-20T10:12:00.000Z",
        assistantTurnItem: { phase: "commentary" },
      });
      yield* seedTurn({
        threadId: "thread:partial",
        runId: "run:partial",
        messageId: "message:partial",
        at: "2026-12-20T10:13:00.000Z",
        assistantTurnItem: { phase: "partial_answer" },
      });
      yield* seedTurn({
        threadId: "thread:async-answer",
        runId: "run:async-answer",
        messageId: "message:async-answer",
        at: "2026-12-20T10:14:00.000Z",
        assistantTurnItem: { phase: "final_answer", delivery: "async" },
      });
      yield* seedTurn({
        threadId: "thread:unverified-codex",
        runId: "run:unverified-codex",
        messageId: "message:unverified-codex",
        at: "2026-12-20T10:14:30.000Z",
        assistantTurnItem: {
          nativeItemRef: { driver: "codex", nativeId: "unverified", strength: "strong" },
        },
      });
      yield* seedTurn({
        threadId: "thread:no-item",
        runId: "run:no-item",
        messageId: "message:no-item",
        at: "2026-12-20T10:15:00.000Z",
        assistantTurnItemPresent: false,
      });
      yield* seedTurn({
        threadId: "thread:continuation",
        runId: "run:continuation",
        messageId: "message:continuation",
        at: "2026-12-20T10:11:00.000Z",
        runOverrides: { restartContinuationOfRunId: "run:dedup" },
      });

      const first = yield* readCaptureTurns(
        projectId,
        { at: "2026-12-20T10:09:00.000Z", id: "" },
        "new",
      );
      const second = yield* readCaptureTurns(
        projectId,
        { at: "2026-12-20T10:09:00.000Z", id: "" },
        "new",
      );
      expect(first).toEqual([
        {
          at: "2026-12-20T10:10:00.000Z",
          id: "run:dedup",
          threadId: "thread:dedup",
          user: "Explain the release step.",
          assistant: "Final visible answer B.",
        },
      ]);
      expect(second).toEqual(first);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "filters new batches by user and run opt-in time for both primary and previous turns",
  () =>
    Effect.gen(function* () {
      const since = "2026-12-20T09:00:00.000Z";
      yield* seedTurn({
        threadId: "thread:since-previous",
        runId: "run:since-failed",
        messageId: "message:since-failed",
        ordinal: 1,
        at: "2026-12-20T08:10:00.000Z",
        user: "Old failed prompt",
        assistantText: "Old partial failure",
        status: "failed",
      });
      yield* seedTurn({
        threadId: "thread:since-previous",
        runId: "run:since-current",
        messageId: "message:since-current",
        ordinal: 2,
        at: "2026-12-20T09:20:00.000Z",
        requestedAt: "2026-12-20T09:10:00.000Z",
        userAt: "2026-12-20T09:10:00.000Z",
        user: "New current prompt",
        assistant: "New current answer",
      });
      yield* seedTurn({
        threadId: "thread:since-pre",
        runId: "run:since-pre",
        messageId: "message:since-pre",
        ordinal: 1,
        at: "2026-12-20T08:30:00.000Z",
        user: "Pre-opt-in completed prompt",
        assistant: "Pre-opt-in completed answer",
      });
      yield* seedTurn({
        threadId: "thread:since-queued",
        runId: "run:since-queued",
        messageId: "message:since-queued",
        ordinal: 1,
        at: "2026-12-20T09:40:00.000Z",
        requestedAt: "2026-12-20T08:40:00.000Z",
        userAt: "2026-12-20T09:40:00.000Z",
        user: "Queued before opt-in prompt",
        assistant: "Completed after opt-in answer",
      });
      yield* seedTurn({
        threadId: "thread:since-user",
        runId: "run:since-user",
        messageId: "message:since-user",
        ordinal: 1,
        at: "2026-12-20T10:00:00.000Z",
        requestedAt: "2026-12-20T09:50:00.000Z",
        userAt: "2026-12-20T08:50:00.000Z",
        user: "User message before opt-in",
        assistant: "Answer after opt-in",
      });
      yield* seedTurn({
        threadId: "thread:since-valid",
        runId: "run:since-valid",
        messageId: "message:since-valid",
        ordinal: 1,
        at: "2026-12-20T10:20:00.000Z",
        requestedAt: "2026-12-20T10:10:00.000Z",
        userAt: "2026-12-20T10:10:00.000Z",
        user: "Valid post opt-in prompt",
        assistant: "Valid post opt-in answer",
      });

      const fresh = yield* readCaptureTurns(
        projectId,
        { at: "2026-01-01T00:00:00.000Z", id: "" },
        "new",
        since,
      );
      expect(fresh.map((turn) => turn.id)).toEqual(["run:since-current", "run:since-valid"]);
      expect(fresh[0]?.previous).toBeUndefined();

      const cursored = yield* readCaptureTurns(
        projectId,
        { at: "2026-12-20T09:20:00.000Z", id: "run:since-current" },
        "new",
        since,
      );
      expect(cursored.map((turn) => turn.id)).toEqual(["run:since-valid"]);

      const history = yield* readCaptureTurns(
        projectId,
        { at: "2026-12-20T11:00:00.000Z", id: "" },
        "history",
        since,
      );
      expect(history.map((turn) => turn.id)).toEqual([
        "run:since-valid",
        "run:since-user",
        "run:since-queued",
        "run:since-current",
        "run:since-pre",
      ]);
      expect(history.find((turn) => turn.id === "run:since-current")?.previous).toEqual({
        at: "2026-12-20T08:10:00.000Z",
        user: "Old failed prompt",
        assistant: "",
        failed: true,
      });
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("ignores turns in an archived project", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO projection_projects ${sql.insert({
      project_id: otherProjectId,
      title: "Archived project",
      workspace_root: "/tmp/archived",
      scripts_json: "[]",
      created_at: T0,
      updated_at: T0,
      deleted_at: null,
      archived_at: T0,
    })}`;
    yield* seedTurn({
      threadId: "thread:archived-project",
      runId: "run:archived-project",
      messageId: "message:archived-project",
      at: "2026-12-20T10:00:00.000Z",
    });
    expect(
      yield* readCaptureTurns(otherProjectId, { at: "2026-12-20T00:00:00.000Z", id: "" }, "new"),
    ).toEqual([]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
