import type {
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ExecutionNode,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type Interval = readonly [start: number, end: number];

type TimingRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "requestedAt" | "completedAt" | "rootNodeId"
> & {
  readonly startedAt?: DateTime.Utc | null | undefined;
  readonly workStartedAt?: DateTime.Utc | undefined;
};

export interface ComputerRunFailureSummary {
  readonly reason: string;
  readonly count: number;
}

interface ComputerTimingProjection {
  readonly thread: { readonly lineage: { readonly isolatedSideChat?: true | undefined } };
  readonly runs: ReadonlyArray<TimingRun>;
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
    readonly status?: string;
    readonly output?: unknown;
    readonly failure?: unknown;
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
  readonly queueMs?: number;
  readonly approvalMs?: number;
  readonly idleWaitMs?: number;
  readonly executionMs?: number;
  readonly actionableFailures?: ReadonlyArray<ComputerRunFailureSummary>;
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

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function parseRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "string") return record(value);
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") || trimmed.length > 1_000_000) return undefined;
  try {
    return record(JSON.parse(trimmed));
  } catch {
    return undefined;
  }
}

function findTiming(value: unknown, depth = 0): Record<string, unknown> | undefined {
  if (depth > 8) return undefined;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findTiming(entry, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  const current = parseRecord(value);
  if (!current) return undefined;
  const timing = parseRecord(current.timing);
  if (timing) return timing;
  for (const entry of Object.values(current)) {
    const found = findTiming(entry, depth + 1);
    if (found) return found;
  }
  return undefined;
}

const failureReason = (value: unknown): string | undefined => {
  const failure = record(value);
  if (!failure) return undefined;
  if (typeof failure.code === "string" && failure.code.trim()) return failure.code.trim();
  if (typeof failure.class === "string" && failure.class.trim()) return failure.class.trim();
  return undefined;
};

function findFailureReason(value: unknown, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findFailureReason(entry, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  const current = parseRecord(value);
  if (!current) return undefined;
  const nestedFailure = failureReason(current.failure);
  if (nestedFailure) return nestedFailure;
  if (
    current.ok === false ||
    current.isError === true ||
    current.is_error === true ||
    current.error != null
  ) {
    const nestedError = failureReason(current.error);
    if (nestedError) return nestedError;
  }
  if (current.status === "blocked" || current.status === "failed") {
    const statusReason = failureReason(current);
    if (statusReason) return statusReason;
    return current.status;
  }
  for (const entry of Object.values(current)) {
    const found = findFailureReason(entry, depth + 1);
    if (found) return found;
  }
  return undefined;
}

const measuredMs = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

export function computerRunTiming(projection: ComputerTimingProjection): ComputerRunTiming | null {
  const tools = projection.turnItems.filter(
    (item) =>
      item.type === "dynamic_tool" &&
      typeof item.toolName === "string" &&
      /^(?:mcp__cox__|cox[.:])?computer_[a-z0-9_]+$/u.test(item.toolName),
  );
  const rawToolRunIds = new Set(tools.map((tool) => tool.runId));
  const run = projection.runs.reduce<TimingRun | undefined>(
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
  const waitRequests = projection.runtimeRequests.filter((item) => {
    if (item.kind === "dynamic_tool_call" || item.kind === "auth_refresh") return false;
    return item.providerTurnId !== null
      ? turnIds.has(item.providerTurnId)
      : nodeIds.has(item.nodeId);
  });
  const spansOf = (
    items: ReadonlyArray<Pick<OrchestrationV2RuntimeRequest, "createdAt" | "resolvedAt">>,
  ) =>
    items.flatMap((item) => {
      const span = interval(item.createdAt, item.resolvedAt);
      return span ? [span] : [];
    });
  const observedUserWaitMs = joinedDuration(spansOf(waitRequests));
  const derivedApprovalMs = joinedDuration(
    spansOf(waitRequests.filter((item) => item.kind !== "user_input")),
  );

  let directQueueMs: number | undefined;
  let directApprovalMs: number | undefined;
  let directIdleWaitMs: number | undefined;
  let directExecutionMs: number | undefined;
  const addTiming = (current: number | undefined, value: unknown): number | undefined => {
    const measured = measuredMs(value);
    return measured === undefined ? current : (current ?? 0) + measured;
  };
  for (const item of fromTool) {
    const timing = findTiming(item.output);
    if (!timing) continue;
    directQueueMs = addTiming(directQueueMs, timing.queueMs);
    directApprovalMs = addTiming(directApprovalMs, timing.approvalMs);
    directIdleWaitMs = addTiming(directIdleWaitMs, timing.idleWaitMs);
    directExecutionMs = addTiming(directExecutionMs, timing.executionMs);
  }
  const workStartedAt = run.workStartedAt ?? run.startedAt;
  const derivedQueueMs =
    workStartedAt === null || workStartedAt === undefined
      ? undefined
      : Math.max(
          0,
          DateTime.toEpochMillis(workStartedAt) - DateTime.toEpochMillis(run.requestedAt),
        );
  const queueMs = directQueueMs ?? derivedQueueMs;
  const approvalMs = directApprovalMs ?? derivedApprovalMs;

  const failureCounts = new Map<string, number>();
  const addFailure = (reason: string) => {
    failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + 1);
  };
  for (const item of projection.turnItems) {
    if (item.runId !== run.id || item.type !== "error") continue;
    addFailure(failureReason(item.failure) ?? "error");
  }
  for (const item of fromTool) {
    const reason = findFailureReason(item.output);
    if (reason) addFailure(reason);
    else if (item.status === "failed") addFailure("tool-failed");
  }
  const actionableFailures = [...failureCounts]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0));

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
    ...(queueMs === undefined ? {} : { queueMs: Math.round(queueMs) }),
    ...(approvalMs === undefined ? {} : { approvalMs: Math.round(approvalMs) }),
    ...(directIdleWaitMs === undefined ? {} : { idleWaitMs: Math.round(directIdleWaitMs) }),
    ...(directExecutionMs === undefined ? {} : { executionMs: Math.round(directExecutionMs) }),
    ...(actionableFailures.length ? { actionableFailures } : {}),
  };
}
