import { OrchestrationV2TurnItem, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { TURN_ITEM_RUN_ORDINAL_STRIDE } from "@t3tools/shared/orchestrationV2Timeline";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export class TurnItemPositionStoreError extends Schema.TaggedError<TurnItemPositionStoreError>()(
  "TurnItemPositionStoreError",
  {
    threadId: ThreadId,
    turnItemId: TurnItemId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isTurnItemPositionStoreError = Schema.is(TurnItemPositionStoreError);

export interface TurnItemPositionStoreV2Shape {
  readonly allocate: (input: {
    readonly threadId: ThreadId;
    readonly turnItemId: TurnItemId;
    readonly runId: RunId | null;
    readonly runOrdinal?: number;
    readonly moveToRun?: boolean;
    readonly keepExisting?: boolean;
    readonly moveToEnd?: boolean;
    // `run_start` takes the run's unused first slot, ahead of its items, and appends once it is taken.
    // `newest_run` puts an item with no run after the items of the newest run that left the queue.
    readonly placement?: "append" | "run_start" | "newest_run";
  }) => Effect.Effect<number, TurnItemPositionStoreError>;
  readonly normalize: (
    item: OrchestrationV2TurnItem,
    runOrdinal?: number,
    moveToEnd?: boolean,
  ) => Effect.Effect<OrchestrationV2TurnItem, TurnItemPositionStoreError>;
}

export class TurnItemPositionStoreV2 extends Context.Service<
  TurnItemPositionStoreV2,
  TurnItemPositionStoreV2Shape
>()("cox/orchestration-v2/TurnItemPositionStore/TurnItemPositionStoreV2") {}

export function preparePosition(
  sql: SqlClient.SqlClient,
  {
    threadId,
    turnItemId,
    runId,
    runOrdinal,
    placement,
    moveToRun,
    keepExisting = !moveToRun,
    moveToEnd,
  }: Parameters<TurnItemPositionStoreV2Shape["allocate"]>[0],
) {
  const run =
    runOrdinal !== undefined
      ? sql`${runOrdinal}`
      : placement === "newest_run"
        ? sql`(SELECT MAX(ordinal) FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId} AND status <> 'queued')`
        : sql`(SELECT ordinal FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId} AND run_id = ${runId})`;
  const bounds = sql`WITH bounds AS (SELECT ${run} * ${TURN_ITEM_RUN_ORDINAL_STRIDE} AS base)`;
  const position = sql<{
    readonly ordinal: number;
  }>`SELECT ordinal FROM orchestration_v2_turn_item_positions
    WHERE thread_id = ${threadId} AND turn_item_id = ${turnItemId}`;
  const lo = sql`(SELECT COALESCE(base,0) FROM bounds)`;
  const range = sql`thread_id = ${threadId} AND ordinal BETWEEN ${lo} AND ${lo}+${TURN_ITEM_RUN_ORDINAL_STRIDE - 1}`;
  const last = sql`(SELECT MAX(ordinal) FROM orchestration_v2_turn_item_positions WHERE ${range})`;
  const next = sql`COALESCE(${last},${lo})+1`;
  const allocate =
    placement === "run_start"
      ? sql`CASE WHEN EXISTS(SELECT 1 FROM orchestration_v2_turn_item_positions WHERE thread_id = ${threadId} AND ordinal = ${lo}) THEN ${next} ELSE ${lo} END`
      : next;
  const writes = [];
  if (moveToEnd || (!keepExisting && (runId !== null || runOrdinal !== undefined))) {
    writes.push(sql`${bounds} UPDATE orchestration_v2_turn_item_positions
      SET ordinal = (${allocate})
      WHERE thread_id = ${threadId} AND turn_item_id = ${turnItemId} AND ${
        moveToEnd
          ? sql`ordinal IS NOT ${last}`
          : sql`ordinal NOT BETWEEN (SELECT base FROM bounds) AND (SELECT base+${TURN_ITEM_RUN_ORDINAL_STRIDE - 1} FROM bounds)`
      }`);
  }
  writes.push(sql`${bounds} INSERT INTO orchestration_v2_turn_item_positions(thread_id,turn_item_id,ordinal)
    SELECT ${threadId},${turnItemId},(${allocate}) WHERE NOT EXISTS (${position})`);
  return { writes, position, ordinal: sql`(${position})` };
}

export const layer: Layer.Layer<TurnItemPositionStoreV2, never, SqlClient.SqlClient> = Layer.effect(
  TurnItemPositionStoreV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const allocate: TurnItemPositionStoreV2Shape["allocate"] =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(
        function* (input) {
          const { threadId, turnItemId } = input;
          const { writes, position } = preparePosition(sql, input);
          yield* Effect.forEach(writes, (statement) => statement, { discard: true });
          const ordinal = (yield* position)[0]?.ordinal;
          if (ordinal === undefined) {
            return yield* new TurnItemPositionStoreError({
              threadId,
              turnItemId,
              cause: "Position allocation returned no row.",
            });
          }
          return ordinal;
        },
        (effect, { threadId, turnItemId }) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isTurnItemPositionStoreError(cause)
                ? cause
                : new TurnItemPositionStoreError({ threadId, turnItemId, cause }),
            ),
          ),
      );

    return TurnItemPositionStoreV2.of({
      allocate,
      // Per-event normalization shares the enclosing orchestration span.
      normalize: Effect.fnUntraced(function* (item, runOrdinal, moveToEnd = false) {
        return yield* allocate({
          threadId: item.threadId,
          turnItemId: item.id,
          runId: item.runId,
          moveToRun: item.type === "user_message" && item.status !== "pending",
          moveToEnd,
          ...(runOrdinal === undefined ? {} : { runOrdinal }),
          ...(item.runId === null &&
          item.nodeId !== null &&
          (item.type === "approval_request" ||
            item.type === "user_input_request" ||
            item.type === "user_message" ||
            item.type === "error")
            ? { placement: "newest_run" as const }
            : {}),
        }).pipe(Effect.map((ordinal) => (item.ordinal === ordinal ? item : { ...item, ordinal })));
      }),
    });
  }),
);
