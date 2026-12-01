import type {
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ExecutionNode,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type Interval = readonly [start: number, end: number];

interface ComputerTimingProjection {
  readonly thread: { readonly lineage: { readonly isolatedSideChat?: true | undefined } };
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "ordinal" | "requestedAt" | "completedAt" | "rootNodeId">
  >;
  readonly attempts: ReadonlyArray<Pick<OrchestrationV2RunAttempt, "id" | "runId">>;
  readonly providerTurns: ReadonlyArray<
    Pick<
      OrchestrationV2ProviderTurn,
      "id" | "runAttemptId" | "nodeId" | "startedAt" | "modelTiming"
    >
  >;
  readonly runtimeRequests: ReadonlyArray<
    Pick<
      OrchestrationV2RuntimeRequest,
      "providerTurnId" | "nodeId" | "kind" | "createdAt" | "resolvedAt"
    >
  >;
  readonly nodes: ReadonlyArray<Pick<OrchestrationV2ExecutionNode, "id" | "runId">>;
  readonly turnItems: ReadonlyArray<{
    readonly type: string;
    readonly runId: OrchestrationV2Run["id"] | null;
    readonly toolName?: string | null;
    readonly startedAt: DateTime.Utc | null;
    readonly completedAt: DateTime.Utc | null;
  }>;
}

export interface ComputerRunTiming {
  readonly runOrdinal: number;
  readonly elapsedMs: number;
  readonly observedToolCalls?: number;
  readonly toolWallMs?: number;
  readonly observedUserWaitMs?: number;
  readonly observedModelRoundtrips?: number;
  readonly measuredProviderTurns: number;
  readonly providerTurns: number;
  readonly firstTokenMs?: number;
}

const interval = (start: DateTime.Utc | null, end: DateTime.Utc | null): Interval | undefined =>
  start === null || end === null
    ? undefined
    : [DateTime.toEpochMillis(start), DateTime.toEpochMillis(end)];

function joinedDuration(intervals: Interval[]): number | undefined {
  if (intervals.length === 0) return undefined;
  intervals.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [start, end] = intervals[0]!;
  for (const [nextStart, nextEnd] of intervals.slice(1)) {
    if (nextStart <= end) end = Math.max(end, nextEnd);
    else {
      total += Math.max(0, end - start);
      [start, end] = [nextStart, nextEnd];
    }
  }
  return total + Math.max(0, end - start);
}

export function computerRunTiming(projection: ComputerTimingProjection): ComputerRunTiming | null {
  const tools = projection.turnItems.filter(
    (item) =>
      item.type === "dynamic_tool" &&
      typeof item.toolName === "string" &&
      /^(?:mcp__cox__|cox[.:])?computer_[a-z0-9_]+$/u.test(item.toolName),
  );
  const rawToolRunIds = new Set(tools.map((tool) => tool.runId));
  const run = projection.runs.reduce<(typeof projection.runs)[number] | undefined>(
    (latest, item) =>
      item.completedAt !== null &&
      (projection.thread.lineage.isolatedSideChat === true || rawToolRunIds.has(item.id)) &&
      (latest === undefined || item.ordinal > latest.ordinal)
        ? item
        : latest,
    undefined,
  );
  if (!run || run.completedAt === null) return null;
  const attemptIds = new Set(
    projection.attempts.filter((item) => item.runId === run.id).map((item) => item.id),
  );
  const nodeIds = new Set(
    projection.nodes.filter((item) => item.runId === run.id).map((item) => item.id),
  );
  const turns = projection.providerTurns
    .filter((item) =>
      item.runAttemptId !== null
        ? attemptIds.has(item.runAttemptId)
        : run.rootNodeId === item.nodeId,
    )
    .sort(
      (a, b) =>
        (a.startedAt ? DateTime.toEpochMillis(a.startedAt) : Infinity) -
        (b.startedAt ? DateTime.toEpochMillis(b.startedAt) : Infinity),
    );
  const turnIds = new Set(turns.map((item) => item.id));
  const measured = turns.flatMap((item) => (item.modelTiming ? [item.modelTiming] : []));
  const firstTokenMs = measured.find((item) => item.firstTokenMs !== undefined)?.firstTokenMs;
  const fromTool = tools.filter((item) => item.runId === run.id);
  const toolWallMs = joinedDuration(
    fromTool.flatMap((item) => {
      const span = interval(item.startedAt, item.completedAt);
      return span ? [span] : [];
    }),
  );
  const observedUserWaitMs = joinedDuration(
    projection.runtimeRequests.flatMap((item) => {
      if (
        item.kind === "dynamic_tool_call" ||
        item.kind === "auth_refresh" ||
        !(item.providerTurnId !== null
          ? turnIds.has(item.providerTurnId)
          : nodeIds.has(item.nodeId))
      )
        return [];
      const span = interval(item.createdAt, item.resolvedAt);
      return span ? [span] : [];
    }),
  );
  return {
    runOrdinal: run.ordinal,
    elapsedMs: Math.max(
      0,
      DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.requestedAt),
    ),
    ...(fromTool.length ? { observedToolCalls: fromTool.length } : {}),
    ...(toolWallMs === undefined ? {} : { toolWallMs }),
    ...(observedUserWaitMs === undefined ? {} : { observedUserWaitMs }),
    ...(measured.length
      ? {
          observedModelRoundtrips: measured.reduce(
            (total, item) => total + item.observedModelRoundtrips,
            0,
          ),
        }
      : {}),
    measuredProviderTurns: measured.length,
    providerTurns: turns.length,
    ...(firstTokenMs === undefined ? {} : { firstTokenMs }),
  };
}
