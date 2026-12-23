import {
  isDelegatedAppThread,
  OrchestrationV2AppThreadJson,
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2RunJson,
  OrchestrationV2TurnItemJson,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { acceptsKnowledge } from "../orchestration-v2/knowledgeContext.ts";

export type CaptureTurn = {
  readonly at: string;
  readonly id: string;
  readonly threadId: string;
  readonly user: string;
  readonly assistant: string;
  readonly previous?: {
    readonly at: string;
    readonly user: string;
    readonly assistant: string;
    readonly failed: boolean;
  };
};

type CaptureCursor = {
  readonly at: string;
  readonly id: string;
};

const CAPTURE_LIMIT = 5;
const CANDIDATE_BATCH = 32;
const ASSISTANT_BATCH = 16;

const decodeThread = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);
const decodeRun = Schema.decodeUnknownOption(Schema.fromJsonString(OrchestrationV2RunJson));
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const decodeTurnItem = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2TurnItemJson),
);

type CandidateRow = {
  readonly run_id: string;
  readonly thread_id: string;
  readonly ordinal: number;
  readonly status: string;
  readonly completed_at: string;
  readonly run_payload: string;
  readonly thread_payload: string;
  readonly user_message_id: string;
  readonly user_payload: string;
};

type PreviousRow = {
  readonly run_id: string;
  readonly thread_id: string;
  readonly ordinal: number;
  readonly status: string;
  readonly completed_at: string;
  readonly run_payload: string;
  readonly user_message_id: string;
  readonly user_payload: string;
};

type AssistantRow = {
  readonly message_id: string;
  readonly role: string;
  readonly streaming: number;
  readonly created_at: string;
  readonly payload_json: string;
};

type AssistantItemRow = {
  readonly turn_item_id: string;
  readonly type: string;
  readonly status: string;
  readonly payload_json: string;
};

function optionValue<A>(option: Option.Option<A>): A | null {
  return Option.isSome(option) ? option.value : null;
}

function wellFormedText(value: string): boolean {
  return value.isWellFormed() && !value.includes("\0");
}

function timestampMillis(value: string): number | null {
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.toEpochMillis(parsed.value) : null;
}

function matchesTimestamp(column: string, value: DateTime.Utc): boolean {
  const columnMillis = timestampMillis(column);
  return columnMillis !== null && columnMillis === DateTime.toEpochMillis(value);
}

function eligibleThread(thread: OrchestrationV2AppThread, projectId: ProjectId): boolean {
  return (
    thread.projectId === projectId &&
    thread.deletedAt === null &&
    thread.archivedAt === null &&
    thread.createdBy === "user" &&
    (thread.creationSource === "web" || thread.creationSource === "mobile") &&
    thread.guestShare == null &&
    thread.linkOrigin == null &&
    thread.delegatedFrom == null &&
    thread.workflowRun == null &&
    thread.historyOrigin !== "v1_import" &&
    thread.forkedFrom === null &&
    thread.lineage.parentThreadId === null &&
    thread.lineage.relationshipToParent === null &&
    thread.lineage.rootThreadId === thread.id &&
    thread.lineage.sideChat !== true &&
    thread.lineage.sideChatContextThreadId === undefined &&
    thread.lineage.isolatedSideChat === undefined &&
    thread.lineage.workflowStep !== true &&
    !isDelegatedAppThread(thread)
  );
}

function eligibleRun(
  run: OrchestrationV2Run,
  thread: OrchestrationV2AppThread,
  row: CandidateRow | PreviousRow,
): boolean {
  return (
    run.id === row.run_id &&
    run.threadId === thread.id &&
    run.threadId === row.thread_id &&
    run.status === row.status &&
    run.ordinal === row.ordinal &&
    run.completedAt !== null &&
    matchesTimestamp(row.completed_at, run.completedAt) &&
    run.delegatedTaskId === undefined &&
    run.delegatedCompletion === undefined &&
    run.restartContinuationOfRunId === undefined &&
    run.usageLimitContinuationOfRunId === undefined
  );
}

function eligibleUserMessage(
  thread: OrchestrationV2AppThread,
  run: OrchestrationV2Run,
  message: OrchestrationV2ConversationMessage,
  row: CandidateRow | PreviousRow,
  since?: string,
): boolean {
  return (
    message.id === row.user_message_id &&
    message.id === run.userMessageId &&
    message.threadId === thread.id &&
    message.runId === run.id &&
    message.role === "user" &&
    message.streaming === false &&
    message.attachments.length === 0 &&
    message.idleCompaction === undefined &&
    message.notification === undefined &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.delegatedCompletion === undefined &&
    message.workflowScript === undefined &&
    message.context?.guest === undefined &&
    message.context?.nativeWorkflow === undefined &&
    !message.id.startsWith("async-answer:") &&
    message.text.trim().length > 0 &&
    wellFormedText(message.text) &&
    acceptsKnowledge({ thread, run, message, promptText: message.text }) &&
    withinSince(run, message, since)
  );
}

function withinSince(
  run: OrchestrationV2Run,
  message: OrchestrationV2ConversationMessage,
  since?: string,
): boolean {
  if (since === undefined) return true;
  const sinceMillis = timestampMillis(since);
  if (sinceMillis === null) return false;
  return (
    DateTime.toEpochMillis(message.createdAt) >= sinceMillis &&
    DateTime.toEpochMillis(run.requestedAt) >= sinceMillis
  );
}

function eligibleAssistantItem(
  item: OrchestrationV2TurnItem,
  threadId: ThreadId,
  runId: string,
  message: OrchestrationV2ConversationMessage,
): boolean {
  return (
    item.type === "assistant_message" &&
    item.threadId === threadId &&
    item.runId === runId &&
    item.messageId === message.id &&
    item.status === "completed" &&
    item.streaming === false &&
    item.text === message.text &&
    (item.nativeItemRef?.driver !== "codex" || item.phase === "final_answer") &&
    item.phase !== "commentary" &&
    item.phase !== "partial_answer" &&
    item.delivery !== "async"
  );
}

function assistantStatus(
  message: OrchestrationV2ConversationMessage,
  threadId: ThreadId,
  runId: string,
  row: AssistantRow,
): "invalid" | "attachments" | "empty" | "text" {
  if (
    message.id !== row.message_id ||
    message.threadId !== threadId ||
    message.runId === null ||
    message.runId !== runId ||
    message.role !== "assistant" ||
    message.streaming !== false ||
    row.role !== "assistant" ||
    row.streaming !== 0 ||
    !matchesTimestamp(row.created_at, message.createdAt) ||
    message.createdBy !== "agent" ||
    message.creationSource !== "provider" ||
    message.notification !== undefined ||
    message.scheduledTaskId !== undefined ||
    message.senderThreadId !== undefined ||
    message.delegatedCompletion !== undefined ||
    message.workflowScript !== undefined ||
    message.idleCompaction !== undefined ||
    message.context?.guest !== undefined ||
    message.context?.nativeWorkflow !== undefined ||
    !wellFormedText(message.text)
  ) {
    return "invalid";
  }
  if (message.attachments.length > 0) return "attachments";
  return message.text.trim().length > 0 ? "text" : "empty";
}

const candidateThreadFilter = (sql: SqlClient.SqlClient) => sql`
  json_valid(t.payload_json)
  AND t.deleted_at IS NULL
  AND t.archived_at IS NULL
  AND json_extract(t.payload_json, '$.projectId') = t.project_id
  AND json_extract(t.payload_json, '$.deletedAt') IS NULL
  AND json_extract(t.payload_json, '$.archivedAt') IS NULL
  AND json_extract(t.payload_json, '$.createdBy') = 'user'
  AND json_extract(t.payload_json, '$.creationSource') IN ('web', 'mobile')
  AND json_extract(t.payload_json, '$.guestShare') IS NULL
  AND json_extract(t.payload_json, '$.linkOrigin') IS NULL
  AND json_extract(t.payload_json, '$.delegatedFrom') IS NULL
  AND json_extract(t.payload_json, '$.workflowRun') IS NULL
  AND json_extract(t.payload_json, '$.forkedFrom') IS NULL
  AND COALESCE(json_extract(t.payload_json, '$.historyOrigin'), 'native') = 'native'
  AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
  AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NULL
  AND json_extract(t.payload_json, '$.lineage.rootThreadId') = t.thread_id
  AND COALESCE(json_extract(t.payload_json, '$.lineage.sideChat'), 0) <> 1
  AND json_extract(t.payload_json, '$.lineage.sideChatContextThreadId') IS NULL
  AND json_extract(t.payload_json, '$.lineage.isolatedSideChat') IS NULL
  AND COALESCE(json_extract(t.payload_json, '$.lineage.workflowStep'), 0) <> 1
`;

const candidateRunFilter = (sql: SqlClient.SqlClient) => sql`
  json_valid(r.payload_json)
  AND json_extract(r.payload_json, '$.threadId') = r.thread_id
  AND json_extract(r.payload_json, '$.status') = r.status
  AND json_extract(r.payload_json, '$.completedAt') IS NOT NULL
  AND json_extract(r.payload_json, '$.delegatedTaskId') IS NULL
  AND json_extract(r.payload_json, '$.delegatedCompletion') IS NULL
  AND json_extract(r.payload_json, '$.restartContinuationOfRunId') IS NULL
  AND json_extract(r.payload_json, '$.usageLimitContinuationOfRunId') IS NULL
`;

const candidateUserFilter = (sql: SqlClient.SqlClient) => sql`
  json_valid(m.payload_json)
  AND m.role = 'user'
  AND m.streaming = 0
  AND json_extract(m.payload_json, '$.id') = m.message_id
  AND json_extract(m.payload_json, '$.threadId') = m.thread_id
  AND json_extract(m.payload_json, '$.runId') = m.run_id
  AND json_extract(m.payload_json, '$.role') = 'user'
  AND COALESCE(json_extract(m.payload_json, '$.streaming'), 0) = 0
  AND json_extract(m.payload_json, '$.createdBy') = 'user'
  AND json_extract(m.payload_json, '$.creationSource') IN ('web', 'mobile')
  AND json_extract(m.payload_json, '$.context.guest') IS NULL
  AND json_extract(m.payload_json, '$.context.nativeWorkflow') IS NULL
  AND json_extract(m.payload_json, '$.senderThreadId') IS NULL
  AND json_extract(m.payload_json, '$.scheduledTaskId') IS NULL
  AND json_extract(m.payload_json, '$.notification') IS NULL
  AND json_extract(m.payload_json, '$.delegatedCompletion') IS NULL
  AND COALESCE(json_extract(m.payload_json, '$.workflowScript'), 0) <> 1
  AND json_extract(m.payload_json, '$.idleCompaction') IS NULL
`;

function readAssistantItem(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  runId: string,
  message: OrchestrationV2ConversationMessage,
): Effect.Effect<OrchestrationV2TurnItem | null, SqlError.SqlError> {
  return Effect.gen(function* () {
    const rows: ReadonlyArray<AssistantItemRow> = yield* sql<AssistantItemRow>`
      SELECT
        item.turn_item_id,
        item.type,
        item.status,
        item.payload_json
      FROM orchestration_v2_projection_turn_items AS item
        INDEXED BY orchestration_v2_projection_turn_items_message_ordinal_idx
      WHERE item.thread_id = ${threadId}
        AND json_extract(item.payload_json, '$.messageId') = ${message.id}
        AND item.type IN ('user_message', 'assistant_message')
        AND json_valid(item.payload_json)
      ORDER BY item.ordinal ASC, item.turn_item_id ASC
      LIMIT ${ASSISTANT_BATCH}
    `;
    for (const row of rows) {
      if (typeof row.payload_json !== "string") continue;
      const item = optionValue(decodeTurnItem(row.payload_json));
      if (
        item === null ||
        row.turn_item_id !== item.id ||
        row.type !== item.type ||
        row.status !== item.status
      ) {
        continue;
      }
      if (eligibleAssistantItem(item, threadId, runId, message)) return item;
    }
    return null;
  });
}

function readAssistant(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  runId: string,
): Effect.Effect<
  | { readonly status: "none" }
  | { readonly status: "attachments" }
  | { readonly status: "text"; readonly text: string },
  SqlError.SqlError
> {
  return Effect.gen(function* () {
    let before: { readonly at: string; readonly id: string } | null = null;
    for (;;) {
      const rows: ReadonlyArray<AssistantRow> = yield* sql<AssistantRow>`
        SELECT
          m.message_id,
          m.role,
          m.streaming,
          m.created_at,
          m.payload_json
        FROM orchestration_v2_projection_messages AS m
        WHERE m.thread_id = ${threadId}
          AND m.run_id = ${runId}
          AND m.role = 'assistant'
          AND m.streaming = 0
          AND json_valid(m.payload_json)
          AND json_extract(m.payload_json, '$.role') = 'assistant'
          AND COALESCE(json_extract(m.payload_json, '$.streaming'), 0) = 0
          AND json_extract(m.payload_json, '$.threadId') = m.thread_id
          AND json_extract(m.payload_json, '$.runId') = m.run_id
          AND json_extract(m.payload_json, '$.createdBy') = 'agent'
          AND json_extract(m.payload_json, '$.creationSource') = 'provider'
          AND json_extract(m.payload_json, '$.notification') IS NULL
          AND json_extract(m.payload_json, '$.scheduledTaskId') IS NULL
          AND json_extract(m.payload_json, '$.senderThreadId') IS NULL
          AND json_extract(m.payload_json, '$.delegatedCompletion') IS NULL
          AND COALESCE(json_extract(m.payload_json, '$.workflowScript'), 0) <> 1
          AND json_extract(m.payload_json, '$.idleCompaction') IS NULL
          AND json_extract(m.payload_json, '$.context.guest') IS NULL
          AND json_extract(m.payload_json, '$.context.nativeWorkflow') IS NULL
          ${before === null ? sql`` : sql`AND (m.created_at < ${before.at} OR (m.created_at = ${before.at} AND m.message_id < ${before.id}))`}
        ORDER BY m.created_at DESC, m.message_id DESC
        LIMIT ${ASSISTANT_BATCH}
      `;
      if (rows.length === 0) return { status: "none" as const };
      for (const row of rows) {
        if (typeof row.created_at !== "string" || typeof row.message_id !== "string") continue;
        const message = optionValue(decodeMessage(row.payload_json));
        if (message === null) continue;
        const status = assistantStatus(message, threadId, runId, row);
        if (status === "invalid") continue;
        if (status === "attachments") return { status: "attachments" as const };
        if (status === "text") {
          const item = yield* readAssistantItem(sql, threadId, runId, message);
          if (item === null) continue;
          return { status: "text" as const, text: message.text };
        }
      }
      const last = rows.at(-1);
      if (
        last === undefined ||
        typeof last.created_at !== "string" ||
        typeof last.message_id !== "string"
      ) {
        return { status: "none" as const };
      }
      before = { at: last.created_at, id: last.message_id };
      if (rows.length < ASSISTANT_BATCH) return { status: "none" as const };
    }
  });
}

function readPrevious(
  sql: SqlClient.SqlClient,
  thread: OrchestrationV2AppThread,
  beforeOrdinal: number,
  since?: string,
): Effect.Effect<CaptureTurn["previous"] | undefined, SqlError.SqlError> {
  return Effect.gen(function* () {
    let ordinalCursor = beforeOrdinal;
    for (;;) {
      const sinceFilter =
        since === undefined
          ? sql``
          : sql`AND julianday(json_extract(r.payload_json, '$.requestedAt')) >= julianday(${since})
              AND julianday(json_extract(m.payload_json, '$.createdAt')) >= julianday(${since})`;
      const rows: ReadonlyArray<PreviousRow> = yield* sql<PreviousRow>`
        SELECT
          r.run_id,
          r.thread_id,
          r.ordinal,
          r.status,
          r.completed_at,
          r.payload_json AS run_payload,
          m.message_id AS user_message_id,
          m.payload_json AS user_payload
        FROM orchestration_v2_projection_runs AS r
          INDEXED BY orchestration_v2_projection_runs_thread_ordinal_idx
        CROSS JOIN orchestration_v2_projection_messages AS m
          INDEXED BY orchestration_v2_projection_messages_run_idx
          ON m.run_id = r.run_id
        WHERE r.thread_id = ${thread.id}
          AND r.ordinal < ${ordinalCursor}
          AND r.status IN ('completed', 'failed')
          AND r.completed_at IS NOT NULL
          AND ${candidateRunFilter(sql)}
          AND m.thread_id = r.thread_id
          AND m.message_id = json_extract(r.payload_json, '$.userMessageId')
          AND ${candidateUserFilter(sql)}
          ${sinceFilter}
        ORDER BY r.ordinal DESC, r.run_id DESC
        LIMIT ${CANDIDATE_BATCH}
      `;
      if (rows.length === 0) return undefined;
      for (const row of rows) {
        if (
          typeof row.run_id !== "string" ||
          typeof row.thread_id !== "string" ||
          typeof row.ordinal !== "number" ||
          typeof row.status !== "string" ||
          typeof row.completed_at !== "string" ||
          typeof row.run_payload !== "string" ||
          typeof row.user_message_id !== "string" ||
          typeof row.user_payload !== "string"
        ) {
          continue;
        }
        const run = optionValue(decodeRun(row.run_payload));
        if (
          run === null ||
          run.threadId !== thread.id ||
          row.thread_id !== thread.id ||
          (run.status !== "completed" && run.status !== "failed") ||
          !eligibleRun(run, thread, row)
        ) {
          continue;
        }
        const userMessage = optionValue(decodeMessage(row.user_payload));
        if (userMessage === null || !eligibleUserMessage(thread, run, userMessage, row, since)) {
          continue;
        }
        const failed = run.status === "failed";
        if (failed) {
          return {
            at: row.completed_at,
            user: userMessage.text,
            assistant: "",
            failed: true,
          };
        }
        const assistant = yield* readAssistant(sql, thread.id, run.id);
        if (assistant.status !== "text") continue;
        return {
          at: row.completed_at,
          user: userMessage.text,
          assistant: assistant.text,
          failed: false,
        };
      }
      const last: PreviousRow | undefined = rows.at(-1);
      if (last === undefined || typeof last.ordinal !== "number" || last.ordinal >= ordinalCursor) {
        return undefined;
      }
      ordinalCursor = last.ordinal;
      if (rows.length < CANDIDATE_BATCH) return undefined;
    }
  });
}

export function readCaptureTurns(
  projectId: ProjectId,
  cursor: CaptureCursor,
  direction: "new" | "history",
  since?: string,
): Effect.Effect<readonly CaptureTurn[], SqlError.SqlError, SqlClient.SqlClient> {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const turns: CaptureTurn[] = [];
    let scanCursor = cursor;
    const ascending = direction === "new";
    const order = ascending ? sql`ASC` : sql`DESC`;
    const sinceFilter =
      ascending && since !== undefined
        ? sql`AND julianday(json_extract(r.payload_json, '$.requestedAt')) >= julianday(${since})
            AND julianday(json_extract(m.payload_json, '$.createdAt')) >= julianday(${since})`
        : sql``;
    const previousSince = ascending ? since : undefined;
    while (turns.length < CAPTURE_LIMIT) {
      const keyset = ascending
        ? sql`(r.completed_at > ${scanCursor.at} OR (r.completed_at = ${scanCursor.at} AND r.run_id > ${scanCursor.id}))`
        : sql`(r.completed_at < ${scanCursor.at} OR (r.completed_at = ${scanCursor.at} AND r.run_id < ${scanCursor.id}))`;
      const rows: ReadonlyArray<CandidateRow> = yield* sql<CandidateRow>`
        SELECT
          r.run_id,
          r.thread_id,
          r.ordinal,
          r.status,
          r.completed_at,
          r.payload_json AS run_payload,
          t.payload_json AS thread_payload,
          m.message_id AS user_message_id,
          m.payload_json AS user_payload
        FROM orchestration_v2_projection_threads AS t
          INDEXED BY orchestration_v2_projection_threads_project_updated_idx
        CROSS JOIN orchestration_v2_projection_runs AS r
          INDEXED BY orchestration_v2_projection_runs_thread_status_idx
          ON r.thread_id = t.thread_id
        CROSS JOIN orchestration_v2_projection_messages AS m
          INDEXED BY orchestration_v2_projection_messages_run_idx
          ON m.run_id = r.run_id
        WHERE t.project_id = ${projectId}
          AND r.status = 'completed'
          AND r.completed_at IS NOT NULL
          AND ${candidateRunFilter(sql)}
          AND ${candidateThreadFilter(sql)}
          AND NOT EXISTS (
            SELECT 1 FROM projection_projects AS p
            WHERE p.project_id = ${projectId}
              AND (p.deleted_at IS NOT NULL OR p.archived_at IS NOT NULL)
          )
          AND m.thread_id = r.thread_id
          AND m.message_id = json_extract(r.payload_json, '$.userMessageId')
          AND ${candidateUserFilter(sql)}
          ${sinceFilter}
          AND ${keyset}
        ORDER BY r.completed_at ${order}, r.run_id ${order}
        LIMIT ${CANDIDATE_BATCH}
      `;
      if (rows.length === 0) break;
      for (const row of rows) {
        if (
          typeof row.run_id !== "string" ||
          typeof row.thread_id !== "string" ||
          typeof row.ordinal !== "number" ||
          typeof row.status !== "string" ||
          typeof row.completed_at !== "string" ||
          typeof row.run_payload !== "string" ||
          typeof row.thread_payload !== "string" ||
          typeof row.user_message_id !== "string" ||
          typeof row.user_payload !== "string"
        ) {
          continue;
        }
        const thread = optionValue(decodeThread(row.thread_payload));
        if (thread === null || thread.id !== row.thread_id || !eligibleThread(thread, projectId)) {
          continue;
        }
        const run = optionValue(decodeRun(row.run_payload));
        if (run === null || run.status !== "completed" || !eligibleRun(run, thread, row)) {
          continue;
        }
        const userMessage = optionValue(decodeMessage(row.user_payload));
        if (
          userMessage === null ||
          !eligibleUserMessage(thread, run, userMessage, row, ascending ? since : undefined)
        ) {
          continue;
        }
        const assistant = yield* readAssistant(sql, thread.id, run.id);
        if (assistant.status !== "text") continue;
        const previous = yield* readPrevious(sql, thread, run.ordinal, previousSince);
        turns.push({
          at: row.completed_at,
          id: run.id,
          threadId: thread.id,
          user: userMessage.text,
          assistant: assistant.text,
          ...(previous === undefined ? {} : { previous }),
        });
        if (turns.length >= CAPTURE_LIMIT) return turns;
      }
      const last: CandidateRow | undefined = rows.at(-1);
      if (
        last === undefined ||
        typeof last.completed_at !== "string" ||
        typeof last.run_id !== "string"
      ) {
        break;
      }
      if (last.completed_at === scanCursor.at && last.run_id === scanCursor.id) {
        break;
      }
      scanCursor = { at: last.completed_at, id: last.run_id };
      if (rows.length < CANDIDATE_BATCH) break;
    }
    return turns;
  });
}
