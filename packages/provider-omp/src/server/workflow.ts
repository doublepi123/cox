import {
  ORCHESTRATION_V2_WORKFLOW_GRAPH_LIMITS,
  OrchestrationV2WorkflowGraph,
} from "@t3tools/contracts";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import { subagentTaskTitle } from "@t3tools/shared/subagentTask";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ompRecord } from "./framing.ts";
import { redactOmpSensitiveText } from "./subagentExecution.ts";

const limits = ORCHESTRATION_V2_WORKFLOW_GRAPH_LIMITS;
const encoder = new TextEncoder();
const decodeGraph = Schema.decodeUnknownOption(OrchestrationV2WorkflowGraph);
const maxTime = 8_640_000_000_000_000;
const maxNodes = 96;
const maxEdges = 256;
const nodeIdBytes = 256;
const promptBytes = 4_096;
const labelBytes = 512;
const progressBytes = 512;
const errorMessageBytes = 1_024;
const errorCodeBytes = 128;
const modelBytes = 256;
const poolBytes = 512;
const maxToolCalls = 512;

type TaskStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
type GraphNodeState =
  | "pending"
  | "blocked"
  | "scheduled"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";
type GraphRunStatus = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";
type WorkerStatus = "pending" | "running" | "completed" | "failed" | "aborted";
type PoolStatus = "active" | "completed" | "failed" | "cancelled";

interface ErrorInfo {
  readonly code: string;
  readonly message: string;
  readonly clipped: boolean;
}

interface ParsedWorkpool {
  readonly pool: string;
  readonly batch?: string;
  readonly items: ReadonlyArray<{ readonly index: number; readonly text: string }>;
}

interface BatchState {
  readonly key: string;
  readonly batchId: string;
  readonly agentId: string;
  readonly order: number;
  readonly nodeId: string;
  prompt: string;
  label: string;
  status: TaskStatus;
  attempt: number;
  startedAt: number | undefined;
  completedAt: number | undefined;
  progress: string | undefined;
  lastError: ErrorInfo | undefined;
  failedItem: ErrorInfo | undefined;
  model: string | undefined;
  parentToolCallId: string | undefined;
  parentOwner: ToolCallOwner | "ambiguous" | undefined;
  parentFromAssignment: boolean;
  clipped: boolean;
}

interface ToolCallOwner {
  readonly runKey: string;
  readonly batchKey: string;
}

interface ToolCallOwnerRecord extends ToolCallOwner {
  readonly ambiguous: boolean;
}

interface PoolRun {
  readonly key: string;
  readonly runId: string;
  readonly name: string;
  readonly order: number;
  createdAt: number;
  updatedAt: number;
  lastSeq: number;
  poolStatus: PoolStatus;
  poolError: ErrorInfo | undefined;
  readonly batches: Map<string, BatchState>;
  readonly usedNodeIds: Set<string>;
  dirty: boolean;
  cached: OrchestrationV2WorkflowGraph | undefined;
}

interface WorkerState {
  readonly agentId: string;
  sessionFile: string | undefined;
  pendingParentToolCallId: string | undefined;
  status: WorkerStatus;
  startedAt: number | undefined;
  completedAt: number | undefined;
  model: string | undefined;
  lastError: ErrorInfo | undefined;
  activeRunKey: string | undefined;
  activeBatchKey: string | undefined;
  lastEventTime: number;
}

interface JobCompletion {
  readonly status: TaskStatus;
  readonly exitCode: number | undefined;
  readonly error: ErrorInfo | undefined;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function record(value: unknown): PiRpcRecord {
  return ompRecord(value);
}

function textBytes(value: string): number {
  return encoder.encode(value).byteLength;
}

function hash(value: string): string {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return (result >>> 0).toString(16).padStart(8, "0");
}

function normalizeTime(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(maxTime, Math.floor(value));
}

function clipBytes(value: string, maxBytes: number) {
  if (textBytes(value) <= maxBytes) return { text: value, clipped: false };
  let text = "";
  let bytes = 0;
  for (const character of value) {
    const width = encoder.encode(character).byteLength;
    if (bytes + width > maxBytes) break;
    bytes += width;
    text += character;
  }
  return { text, clipped: true };
}

function boundedText(value: string, maxBytes: number) {
  return clipBytes(redactOmpSensitiveText(value), maxBytes);
}

function identity(value: unknown, maxBytes: number = limits.idBytes): string | undefined {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxBytes &&
    textBytes(value) <= maxBytes
    ? value
    : undefined;
}

function stableIdentity(value: string, prefix: string, maxBytes: number = poolBytes): string {
  const trimmed = redactOmpSensitiveText(value).trim();
  return identity(trimmed, maxBytes) ?? `${prefix}:${hash(value)}`;
}

function errorInfo(code: string, message: string): ErrorInfo {
  const cleanCode = clipBytes(
    redactOmpSensitiveText(code).replace(/\s+/gu, " ").trim(),
    errorCodeBytes,
  );
  const cleanMessage = boundedText(message, errorMessageBytes);
  return {
    code: cleanCode.text.length > 0 ? cleanCode.text : "error",
    message: cleanMessage.text,
    clipped: cleanCode.clipped || cleanMessage.clipped,
  };
}

function sameError(left: ErrorInfo | undefined, right: ErrorInfo | undefined): boolean {
  return left === right || (left?.code === right?.code && left?.message === right?.message);
}

function messageText(message: PiRpcRecord): string {
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => {
        const block = record(part);
        return block.type === "text" || block.type === undefined
          ? typeof block.text === "string"
            ? block.text
            : ""
          : "";
      })
      .filter((value) => value.length > 0)
      .join("\n");
  }
  return typeof message.errorMessage === "string" ? message.errorMessage : "";
}

function attrValue(attributes: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i");
  const match = pattern.exec(attributes);
  return match === null ? undefined : (match[1] ?? match[2] ?? match[3]);
}

export function parseOmpWorkpoolPrompt(value: string): ParsedWorkpool | undefined {
  const text = value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
  const open = /<workpool\b([^>]*)>/i.exec(text);
  if (open === null) return undefined;
  const pool = attrValue(open[1] ?? "", "pool")?.trim();
  if (pool === undefined || pool.length === 0) return undefined;
  const batch = attrValue(open[1] ?? "", "batch")?.trim();
  const rest = text.slice(open.index + open[0].length);
  const close = rest.toLowerCase().indexOf("</workpool>");
  const body = close === -1 ? rest : rest.slice(0, close);
  const headings = [...body.matchAll(/^[ \t]*##[ \t]+Item[ \t]+(\d+)\b[^\r\n]*(?:\r\n|\n|$)/gim)];
  const items: Array<{ readonly index: number; readonly text: string }> = [];
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index];
    if (heading === undefined) continue;
    const itemIndex = Number(heading[1]);
    if (!Number.isSafeInteger(itemIndex) || itemIndex < 0) continue;
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headings[index + 1]?.index ?? body.length;
    items.push({ index: itemIndex, text: body.slice(start, end).trim() });
  }
  return {
    pool,
    ...(batch !== undefined && batch.length > 0 ? { batch } : {}),
    items,
  };
}

function itemStatus(value: unknown): TaskStatus | undefined {
  switch (value) {
    case "queued":
    case "pending":
      return "pending";
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "aborted":
      return "cancelled";
    default:
      return undefined;
  }
}

function workerStatus(value: unknown): WorkerStatus | undefined {
  switch (value) {
    case "started":
      return "running";
    case "pending":
    case "running":
    case "completed":
    case "failed":
    case "aborted":
      return value;
    default:
      return undefined;
  }
}

function isTerminalStatus(value: TaskStatus | WorkerStatus | PoolStatus | GraphNodeState): boolean {
  return (
    value === "completed" || value === "failed" || value === "cancelled" || value === "aborted"
  );
}

function timeIso(value: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(normalizeTime(value)));
}

export class OmpWorkflow {
  private readonly runs = new Map<string, PoolRun>();
  private readonly workers = new Map<string, WorkerState>();
  private readonly changedRuns = new Set<PoolRun>();
  private readonly relationshipChanges = new Set<PoolRun>();
  private readonly history = new Map<
    string,
    { readonly lastSeq: number; readonly updatedAt: number }
  >();
  private readonly toolCallOwners = new Map<string, ToolCallOwnerRecord>();
  private runOrder = 0;
  private batchOrder = 0;
  private boundSessionId: string | undefined;

  reset(): void {
    this.runs.clear();
    this.workers.clear();
    this.changedRuns.clear();
    this.relationshipChanges.clear();
    this.toolCallOwners.clear();
    this.runOrder = 0;
    this.batchOrder = 0;
    this.boundSessionId = undefined;
  }

  observe(event: PiRpcRecord, now: number): boolean {
    const at = normalizeTime(now);
    switch (nonEmpty(event.type)) {
      case "subagent_lifecycle":
        this.observeLifecycle(event, at);
        break;
      case "subagent_progress":
        this.observeProgress(event, at);
        break;
      case "subagent_event":
        this.observeSubagentEvent(event, at);
        break;
      case "irc_message":
        this.applyWorkpoolMessage(record(event.message), at);
        break;
      case "message_start":
      case "message_end":
        this.observeParentMessage(event, at);
        break;
      default:
        break;
    }
    return this.finalize(at);
  }

  observeRoster(agents: ReadonlyArray<unknown>): boolean {
    let latest = 0;
    for (const run of this.runs.values()) latest = Math.max(latest, run.updatedAt);
    for (const value of agents) {
      const agent = record(value);
      const id = nonEmpty(agent.id);
      if (id === undefined) continue;
      const at =
        typeof agent.lastUpdate === "number" &&
        Number.isFinite(agent.lastUpdate) &&
        agent.lastUpdate >= 0
          ? normalizeTime(agent.lastUpdate)
          : latest;
      if (at > latest) latest = at;
      const progress = record(agent.progress);
      this.observeProgress(
        {
          type: "subagent_progress",
          payload: {
            id,
            sessionFile: agent.sessionFile,
            task: agent.task,
            assignment: agent.assignment,
            parentToolCallId: agent.parentToolCallId,
            progress: {
              ...progress,
              id,
              status: agent.status,
              task: agent.task,
              assignment: agent.assignment,
            },
          },
        },
        at,
      );
    }
    return this.finalize(latest);
  }

  snapshotResults(nativeThreadId: string): ReadonlyArray<PiRpcRecord> {
    if (this.boundSessionId === undefined) this.boundSessionId = nativeThreadId;
    else if (this.boundSessionId !== nativeThreadId) return [];
    const parentSessionId = stableIdentity(nativeThreadId, "omp-session");
    const results: PiRpcRecord[] = [];
    const runs = [...this.runs.values()].sort((left, right) => left.order - right.order);
    for (const run of runs) {
      if (run.batches.size === 0) continue;
      if (run.cached === undefined || run.dirty) {
        const built = this.buildGraph(run, parentSessionId);
        if (built === undefined) continue;
        run.cached = built;
        run.dirty = false;
      }
      const graph = run.cached;
      if (graph === undefined) continue;
      const counts = new Map<string, number>();
      for (const node of graph.nodes) counts.set(node.state, (counts.get(node.state) ?? 0) + 1);
      const summary = [...counts].map(([state, count]) => `${count} ${state}`).join(", ");
      const terminal =
        graph.status === "completed" || graph.status === "failed" || graph.status === "cancelled";
      results.push({
        nativeTaskId: `${nativeThreadId}/workpool:${graph.runId}`,
        taskRef: graph.runId,
        agent: graph.name,
        task: graph.name,
        status: graph.status === "paused" ? "waiting" : graph.status,
        finished: terminal,
        stopReason:
          graph.status === "cancelled" ? "aborted" : graph.status === "failed" ? "error" : "stop",
        startedAt: timeIso(graph.createdAt),
        updatedAt: timeIso(graph.updatedAt),
        ...(terminal ? { completedAt: timeIso(graph.updatedAt) } : {}),
        workflow: {
          name: graph.name,
          runHandles: { runId: graph.runId },
          phases: [],
          agents: [],
          graph,
        },
        messages: [
          {
            role: "assistant",
            content: [
              {
                type: "text",
                text: `${graph.name}: ${graph.status}${summary.length > 0 ? ` (${summary})` : ""}${graph.truncated === true ? " [truncated]" : ""}`,
              },
            ],
          },
        ],
      });
    }
    return results;
  }

  private finalize(at: number): boolean {
    if (this.changedRuns.size === 0 && this.relationshipChanges.size === 0) return false;
    for (const run of this.changedRuns) {
      run.lastSeq++;
      run.updatedAt = Math.max(run.updatedAt, at, run.createdAt);
      run.dirty = true;
      this.history.set(run.key, { lastSeq: run.lastSeq, updatedAt: run.updatedAt });
    }
    for (const run of this.relationshipChanges) {
      if (this.changedRuns.has(run)) continue;
      run.lastSeq++;
      if (!this.runIsTerminal(run)) run.updatedAt = Math.max(run.updatedAt, at, run.createdAt);
      run.dirty = true;
      this.history.set(run.key, { lastSeq: run.lastSeq, updatedAt: run.updatedAt });
    }
    this.changedRuns.clear();
    this.relationshipChanges.clear();
    return true;
  }

  private touch(run: PoolRun): void {
    this.changedRuns.add(run);
  }

  private runIsTerminal(run: PoolRun): boolean {
    if (run.batches.size === 0) return false;
    for (const batch of run.batches.values()) if (!isTerminalStatus(batch.status)) return false;
    return true;
  }

  private exportedNodeIds(run: PoolRun): Set<string> {
    const all = [...run.batches.values()].sort(
      (left, right) => left.order - right.order || left.nodeId.localeCompare(right.nodeId),
    );
    const retained = all.length > maxNodes ? all.slice(all.length - maxNodes) : all;
    return new Set(retained.map((batch) => batch.nodeId));
  }

  private markRelationshipChange(run: PoolRun): void {
    if (run.cached === undefined) return;
    const next = this.buildGraph(run, run.cached.parentSessionId);
    if (next === undefined || !relationshipsChanged(run.cached, next)) return;
    run.cached = next;
    run.dirty = true;
    this.relationshipChanges.add(run);
  }

  private resolveToolCallOwner(callId: string, childOrder: number): ToolCallOwner | undefined {
    const entry = this.toolCallOwners.get(callId);
    if (entry === undefined || entry.ambiguous) return undefined;
    const ownerRun = this.runs.get(entry.runKey);
    if (ownerRun === undefined) return undefined;
    const ownerBatch = ownerRun.batches.get(entry.batchKey);
    if (ownerBatch === undefined || ownerBatch.order >= childOrder) return undefined;
    return { runKey: entry.runKey, batchKey: entry.batchKey };
  }

  private bindBatchParent(batch: BatchState): boolean {
    if (batch.parentToolCallId === undefined || batch.parentOwner !== undefined) return false;
    if (this.toolCallOwners.get(batch.parentToolCallId)?.ambiguous) {
      batch.parentOwner = "ambiguous";
      return false;
    }
    const owner = this.resolveToolCallOwner(batch.parentToolCallId, batch.order);
    if (owner === undefined) return false;
    batch.parentOwner = owner;
    return true;
  }

  private bindPendingParents(callId: string): void {
    for (const run of this.runs.values()) {
      let affected = false;
      for (const batch of run.batches.values()) {
        if (batch.parentToolCallId !== callId) continue;
        if (this.bindBatchParent(batch)) affected = true;
      }
      if (affected) this.markRelationshipChange(run);
    }
  }

  private setBatchParent(run: PoolRun, batch: BatchState, parent: string): void {
    if (batch.parentToolCallId === parent) return;
    batch.parentToolCallId = parent;
    batch.parentOwner = undefined;
    this.bindBatchParent(batch);
    this.touch(run);
  }

  private invalidateUpstreamReferences(ownerRun: PoolRun): void {
    const retained = this.exportedNodeIds(ownerRun);
    for (const run of this.runs.values()) {
      if (run === ownerRun || run.cached === undefined) continue;
      const affected = run.cached.nodes.some(
        (node) =>
          node.upstreamTask?.runId === ownerRun.runId && !retained.has(node.upstreamTask.nodeId),
      );
      if (affected) this.markRelationshipChange(run);
    }
  }

  private poolKey(value: string): string {
    return stableIdentity(value, "pool");
  }

  private ensureRun(poolKey: string, at: number): PoolRun {
    const existing = this.runs.get(poolKey);
    if (existing !== undefined) return existing;
    const previous = this.history.get(poolKey);
    const createdAt = Math.max(at, previous?.updatedAt ?? 0);
    const run: PoolRun = {
      key: poolKey,
      runId: poolKey,
      name: poolKey,
      order: ++this.runOrder,
      createdAt,
      updatedAt: createdAt,
      lastSeq: previous?.lastSeq ?? 0,
      poolStatus: "active",
      poolError: undefined,
      batches: new Map(),
      usedNodeIds: new Set(),
      dirty: true,
      cached: undefined,
    };
    this.runs.set(poolKey, run);
    return run;
  }

  private workerFor(id: string, sessionFile?: string): WorkerState | undefined {
    const existing = this.workers.get(id);
    if (existing !== undefined) {
      if (
        existing.sessionFile !== undefined &&
        sessionFile !== undefined &&
        existing.sessionFile !== sessionFile
      )
        return undefined;
      if (existing.sessionFile === undefined && sessionFile !== undefined)
        existing.sessionFile = sessionFile;
      return existing;
    }
    const worker: WorkerState = {
      agentId: id,
      sessionFile,
      pendingParentToolCallId: undefined,
      status: "pending",
      startedAt: undefined,
      completedAt: undefined,
      model: undefined,
      lastError: undefined,
      activeRunKey: undefined,
      activeBatchKey: undefined,
      lastEventTime: 0,
    };
    this.workers.set(id, worker);
    return worker;
  }

  private allocateNodeId(run: PoolRun, preferred: string): string {
    const redacted = redactOmpSensitiveText(preferred);
    const base = clipBytes(
      identity(redacted, nodeIdBytes) ?? `batch:${hash(preferred)}`,
      nodeIdBytes,
    ).text;
    const safeBase = base.trim().length > 0 ? base : `batch:${hash(preferred)}`;
    let candidate = safeBase;
    let suffix = 2;
    while (run.usedNodeIds.has(candidate)) {
      const marker = `#${suffix++}`;
      candidate = `${clipBytes(safeBase, Math.max(1, nodeIdBytes - textBytes(marker))).text}${marker}`;
    }
    run.usedNodeIds.add(candidate);
    return candidate;
  }

  private activeBatch(
    worker: WorkerState,
  ): { readonly run: PoolRun; readonly batch: BatchState } | undefined {
    if (worker.activeRunKey !== undefined && worker.activeBatchKey !== undefined) {
      const run = this.runs.get(worker.activeRunKey);
      const batch = run?.batches.get(worker.activeBatchKey);
      if (run !== undefined && batch !== undefined && !isTerminalStatus(batch.status))
        return { run, batch };
    }
    let found: { readonly run: PoolRun; readonly batch: BatchState } | undefined;
    for (const run of this.runs.values()) {
      for (const batch of run.batches.values()) {
        if (batch.agentId !== worker.agentId || isTerminalStatus(batch.status)) continue;
        if (found === undefined || batch.order > found.batch.order) found = { run, batch };
      }
    }
    return found;
  }

  private latestBatch(
    worker: WorkerState,
  ): { readonly run: PoolRun; readonly batch: BatchState } | undefined {
    let found: { readonly run: PoolRun; readonly batch: BatchState } | undefined;
    for (const run of this.runs.values()) {
      for (const batch of run.batches.values()) {
        if (
          batch.agentId === worker.agentId &&
          (found === undefined || batch.order > found.batch.order)
        )
          found = { run, batch };
      }
    }
    return found;
  }

  private updateParent(
    worker: WorkerState,
    parent: string | undefined,
    allowPending: boolean,
  ): void {
    if (parent === undefined) return;
    const active = this.activeBatch(worker);
    if (active === undefined) {
      if (allowPending) worker.pendingParentToolCallId = parent;
      return;
    }
    worker.pendingParentToolCallId = undefined;
    if (active.batch.parentFromAssignment) return;
    if (active.batch.parentToolCallId === parent) {
      if (this.bindBatchParent(active.batch)) this.touch(active.run);
      return;
    }
    this.setBatchParent(active.run, active.batch, parent);
  }

  private startWorkerTurn(worker: WorkerState, at: number): void {
    const active = this.activeBatch(worker);
    if (active !== undefined) {
      const { run, batch } = active;
      let changed = false;
      if (batch.status === "pending") {
        batch.status = "running";
        changed = true;
      }
      if (batch.startedAt === undefined) {
        batch.startedAt = at;
        changed = true;
      }
      if (batch.attempt < 1) {
        batch.attempt = 1;
        changed = true;
      }
      if (changed) this.touch(run);
      worker.status = "running";
      worker.completedAt = undefined;
      return;
    }
    if (worker.status === "running" && worker.completedAt === undefined) return;
    worker.status = "running";
    worker.startedAt = at;
    worker.completedAt = undefined;
    worker.lastError = undefined;
    worker.activeRunKey = undefined;
    worker.activeBatchKey = undefined;
  }

  private finishWorker(worker: WorkerState, status: WorkerStatus, at: number): void {
    worker.pendingParentToolCallId = undefined;
    const active = this.activeBatch(worker);
    const terminal = isTerminalStatus(worker.status);
    if (!terminal || worker.status === status) {
      worker.status = status;
      if (worker.completedAt === undefined)
        worker.completedAt = Math.max(at, worker.startedAt ?? at);
    } else if (worker.status === "completed" && status === "failed") {
      worker.status = "failed";
    }
    if (status === "completed") worker.lastError = undefined;
    if (active === undefined) return;
    const { run, batch } = active;
    const batchStatus: TaskStatus =
      status === "completed" ? "completed" : status === "failed" ? "failed" : "cancelled";
    this.terminalizeBatch(
      run,
      batch,
      batchStatus,
      at,
      status === "failed" ? worker.lastError : undefined,
    );
    if (worker.activeRunKey === run.key && worker.activeBatchKey === batch.key) {
      worker.activeRunKey = undefined;
      worker.activeBatchKey = undefined;
    }
  }

  private observeLifecycle(event: PiRpcRecord, at: number): void {
    const payload = record(event.payload);
    const id = nonEmpty(payload.id);
    if (id === undefined) return;
    const worker = this.workerFor(id, nonEmpty(payload.sessionFile));
    if (worker === undefined || (worker.lastEventTime > 0 && at < worker.lastEventTime)) return;
    const status = workerStatus(payload.status);
    if (status === "running") this.startWorkerTurn(worker, at);
    this.updateParent(worker, nonEmpty(payload.parentToolCallId), status === "running");
    if (status === "completed" || status === "failed" || status === "aborted")
      this.finishWorker(worker, status, at);
    worker.lastEventTime = Math.max(worker.lastEventTime, at);
  }

  private observeProgress(event: PiRpcRecord, at: number): void {
    const payload = record(event.payload);
    const progress = record(payload.progress);
    const id = nonEmpty(progress.id) ?? nonEmpty(payload.id);
    if (id === undefined) return;
    const worker = this.workerFor(id, nonEmpty(payload.sessionFile));
    if (worker === undefined || (worker.lastEventTime > 0 && at < worker.lastEventTime)) return;
    const status = workerStatus(progress.status) ?? workerStatus(payload.status);
    const parent = nonEmpty(payload.parentToolCallId);
    let assigned = false;
    for (const candidate of [
      payload.assignment,
      payload.task,
      progress.assignment,
      progress.task,
    ]) {
      if (typeof candidate !== "string") continue;
      const parsed = parseOmpWorkpoolPrompt(candidate);
      if (parsed === undefined) continue;
      const { run, batch } = this.recordBatchEnvelope(worker, candidate, parsed, at, parent);
      if (parent !== undefined && !batch.parentFromAssignment) {
        this.setBatchParent(run, batch, parent);
        batch.parentFromAssignment = true;
      }
      if (isTerminalStatus(batch.status)) return;
      assigned = true;
      break;
    }
    if (!assigned)
      this.updateParent(
        worker,
        parent,
        status !== "completed" && status !== "failed" && status !== "aborted",
      );
    const model = nonEmpty(progress.resolvedModelIdentity) ?? nonEmpty(progress.resolvedModel);
    if (model !== undefined) {
      const bounded = boundedText(model, modelBytes);
      if (bounded.text.trim().length > 0 && worker.model !== bounded.text) {
        worker.model = bounded.text;
        const active = this.activeBatch(worker);
        if (active !== undefined && active.batch.model !== bounded.text) {
          active.batch.model = bounded.text;
          if (bounded.clipped) active.batch.clipped = true;
          this.touch(active.run);
        }
      }
    }
    const stage =
      nonEmpty(progress.stage) ?? nonEmpty(progress.lastIntent) ?? nonEmpty(progress.currentTool);
    const active = this.activeBatch(worker);
    if (stage !== undefined && active !== undefined) {
      const bounded = boundedText(stage, progressBytes);
      if (active.batch.progress !== bounded.text) {
        active.batch.progress = bounded.text;
        if (bounded.clipped) active.batch.clipped = true;
        this.touch(active.run);
      }
    }
    const retryState = record(progress.retryState);
    const retryFailure = record(progress.retryFailure);
    if (status !== "completed") {
      if (retryState.attempt !== undefined) this.applyRetry(worker, retryState, "start", at);
      if (retryFailure.attempt !== undefined || retryFailure.errorMessage !== undefined)
        this.applyRetry(worker, retryFailure, "failure", at);
    }
    if (status === "running") {
      if (retryState.attempt === undefined && retryFailure.attempt === undefined)
        this.clearRetryError(worker);
      if (active === undefined && isTerminalStatus(worker.status)) {
        worker.lastEventTime = Math.max(worker.lastEventTime, at);
        return;
      }
      worker.status = "running";
      worker.completedAt = undefined;
      if (worker.startedAt === undefined) worker.startedAt = at;
    } else if (status === "completed" || status === "failed" || status === "aborted") {
      this.finishWorker(worker, status, at);
    }
    worker.lastEventTime = Math.max(worker.lastEventTime, at);
  }

  private applyRetry(
    worker: WorkerState,
    retry: PiRpcRecord,
    kind: "start" | "failure",
    at: number,
  ): void {
    const raw = retry.attempt;
    const validAttempt =
      typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw : undefined;
    if (kind === "start" && validAttempt === undefined) return;
    const active = this.activeBatch(worker);
    if (active === undefined || (kind === "start" && isTerminalStatus(active.batch.status))) return;
    const { run, batch } = active;
    let changed = false;
    const attempt =
      validAttempt === undefined ? undefined : Math.min(Number.MAX_SAFE_INTEGER, validAttempt + 1);
    if (attempt !== undefined && attempt > batch.attempt) {
      batch.attempt = attempt;
      changed = true;
    }
    if (kind === "start") {
      if (batch.status === "pending") {
        batch.status = "running";
        changed = true;
      }
      if (batch.startedAt === undefined) {
        batch.startedAt = at;
        changed = true;
      }
    }
    const error = errorInfo(
      kind === "start" ? "auto_retry" : "auto_retry_failed",
      typeof retry.errorMessage === "string" && retry.errorMessage.length > 0
        ? retry.errorMessage
        : kind === "start"
          ? "Retrying"
          : "Auto-retry failed",
    );
    if (!sameError(batch.lastError, error)) {
      batch.lastError = error;
      if (error.clipped) batch.clipped = true;
      changed = true;
    }
    if (kind === "start" && batch.progress === undefined) {
      const max =
        typeof retry.maxAttempts === "number" && Number.isSafeInteger(retry.maxAttempts)
          ? retry.maxAttempts
          : undefined;
      const bounded = boundedText(
        `Retrying (attempt ${validAttempt}${max === undefined ? "" : `/${max}`})`,
        progressBytes,
      );
      batch.progress = bounded.text;
      if (bounded.clipped) batch.clipped = true;
      changed = true;
    }
    if (changed) this.touch(run);
    if (kind === "start" && worker.status !== "running") {
      worker.status = "running";
      if (worker.startedAt === undefined) worker.startedAt = at;
    }
  }

  private clearRetryError(worker: WorkerState): void {
    const active = this.activeBatch(worker);
    if (active === undefined) return;
    let changed = false;
    if (active.batch.lastError?.code.startsWith("auto_retry") === true) {
      active.batch.lastError = undefined;
      changed = true;
    }
    if (active.batch.progress?.startsWith("Retrying (") === true) {
      active.batch.progress = undefined;
      changed = true;
    }
    if (changed) this.touch(active.run);
  }

  private recordBatchEnvelope(
    worker: WorkerState,
    rawText: string,
    parsed: ParsedWorkpool,
    at: number,
    reportedParent?: string,
  ): { run: PoolRun; batch: BatchState } {
    const pool = parsed.pool.trim();
    const runKey = this.poolKey(pool);
    const run = this.ensureRun(runKey, at);
    const openIndex = rawText.search(/<workpool\b/i);
    const source = openIndex > 0 ? rawText.slice(openIndex) : rawText;
    const prompt = boundedText(source, promptBytes);
    let batchId = parsed.batch?.trim();
    if (batchId === undefined || batchId.length === 0) {
      let match: BatchState | undefined;
      for (const candidate of run.batches.values()) {
        if (candidate.agentId !== worker.agentId) continue;
        if (
          candidate.prompt === prompt.text &&
          (match === undefined || candidate.order > match.order)
        )
          match = candidate;
      }
      if (match !== undefined) batchId = match.batchId;
      else {
        let count = 0;
        for (const candidate of run.batches.values())
          if (candidate.agentId === worker.agentId) count++;
        batchId = `${pool}-${worker.agentId}-b${count + 1}`;
      }
    }
    const key = `${batchId}\0${worker.agentId}`;
    let batch = run.batches.get(key);
    let changed = false;
    if (batch === undefined) {
      const pendingParentToolCallId = reportedParent ?? worker.pendingParentToolCallId;
      worker.pendingParentToolCallId = undefined;
      const startedAt =
        worker.status === "running" &&
        worker.activeBatchKey === undefined &&
        worker.startedAt !== undefined
          ? worker.startedAt
          : at;
      worker.status = "running";
      worker.startedAt = startedAt;
      worker.completedAt = undefined;
      worker.lastError = undefined;
      worker.activeRunKey = run.key;
      worker.activeBatchKey = key;
      const label = boundedText(subagentTaskTitle(null, source) ?? batchId, labelBytes);
      batch = {
        key,
        batchId,
        agentId: worker.agentId,
        order: ++this.batchOrder,
        nodeId: this.allocateNodeId(run, batchId),
        prompt: prompt.text,
        label: label.text.trim().length > 0 ? label.text : batchId,
        status: "running",
        attempt: 1,
        startedAt,
        completedAt: undefined,
        progress: undefined,
        lastError: undefined,
        failedItem: undefined,
        model: worker.model,
        parentToolCallId: pendingParentToolCallId,
        parentFromAssignment: reportedParent !== undefined,
        parentOwner: undefined,
        clipped: prompt.clipped || label.clipped,
      };
      this.bindBatchParent(batch);
      run.batches.set(key, batch);
      if (run.batches.size > maxNodes) this.invalidateUpstreamReferences(run);
      changed = true;
    } else if (!isTerminalStatus(batch.status)) {
      worker.activeRunKey = run.key;
      worker.activeBatchKey = key;
    }
    if (!isTerminalStatus(batch.status) && batch.status === "pending") {
      batch.status = "running";
      changed = true;
    }
    if (batch.startedAt === undefined) {
      batch.startedAt = at;
      changed = true;
    }
    if (batch.attempt < 1) {
      batch.attempt = 1;
      changed = true;
    }
    if (batch.prompt !== prompt.text) {
      batch.prompt = prompt.text;
      const label = boundedText(subagentTaskTitle(null, source) ?? batch.batchId, labelBytes);
      batch.label = label.text.trim().length > 0 ? label.text : batch.batchId;
      if (prompt.clipped || label.clipped) batch.clipped = true;
      changed = true;
    }
    if (batch.model === undefined && worker.model !== undefined) {
      batch.model = worker.model;
      changed = true;
    }
    if (changed) this.touch(run);
    return { run, batch };
  }

  private applyWorkpoolMessage(message: PiRpcRecord, at: number): void {
    if (nonEmpty(message.customType) !== "irc:workpool") return;
    const details = record(message.details);
    const pool = nonEmpty(details.pool);
    if (pool === undefined) return;
    const mode = nonEmpty(details.mode);
    const body = typeof details.body === "string" ? details.body : messageText(message);
    if (mode === "batch") {
      const to = nonEmpty(details.to);
      if (to === undefined) return;
      const worker = this.workerFor(to);
      if (worker === undefined) return;
      const parsed = parseOmpWorkpoolPrompt(body);
      if (parsed !== undefined) this.recordBatchEnvelope(worker, body, parsed, at);
      return;
    }
    if (mode === "completed" || mode === "cancelled") {
      const status: PoolStatus = mode === "completed" ? "completed" : "cancelled";
      const run = this.runs.get(this.poolKey(pool));
      if (run !== undefined) this.setPoolStatus(run, status, undefined, at);
    }
  }

  private setPoolStatus(
    run: PoolRun,
    status: PoolStatus,
    error: ErrorInfo | undefined,
    at: number,
  ): void {
    if ((run.poolStatus === "failed" || run.poolStatus === "cancelled") && status === "completed")
      return;
    if (run.poolStatus === "failed" && status === "cancelled") return;
    let changed = false;
    if (run.poolStatus !== status) {
      run.poolStatus = status;
      changed = true;
    }
    if (error !== undefined && !sameError(run.poolError, error)) {
      run.poolError = error;
      changed = true;
    }
    if (changed) this.touch(run);
    if (status === "completed" || status === "failed" || status === "cancelled") {
      for (const batch of run.batches.values()) {
        if (isTerminalStatus(batch.status)) continue;
        const batchStatus: TaskStatus =
          status === "failed" ? "failed" : status === "cancelled" ? "cancelled" : "completed";
        this.terminalizeBatch(
          run,
          batch,
          batchStatus,
          at,
          status === "failed" ? (error ?? errorInfo("pool_failed", "Workpool failed")) : undefined,
        );
      }
    }
  }

  private observeParentMessage(event: PiRpcRecord, at: number): void {
    const message = record(event.message);
    if (nonEmpty(message.customType) === "async-result") this.observeAsyncResult(message, at);
    else if (nonEmpty(message.customType) === "irc:workpool")
      this.applyWorkpoolMessage(message, at);
  }

  private observeAsyncResult(message: PiRpcRecord, at: number): void {
    this.applyWorkpoolResultText(messageText(message), at);
    const details = record(message.details);
    const jobs = Array.isArray(details.jobs) ? details.jobs : [];
    for (const value of jobs) {
      const job = record(value);
      const jobId = nonEmpty(job.jobId);
      if (jobId === undefined) continue;
      const jobType = nonEmpty(job.type);
      if (jobType !== undefined && jobType !== "task") continue;
      const status = itemStatus(job.status);
      if (status === undefined) continue;
      const exitCode =
        typeof job.exitCode === "number" && Number.isSafeInteger(job.exitCode)
          ? job.exitCode
          : undefined;
      const failed =
        status === "failed" || (status === "completed" && exitCode !== undefined && exitCode !== 0);
      const completion: JobCompletion = {
        status: failed ? "failed" : status,
        exitCode,
        error: failed
          ? errorInfo(
              exitCode !== undefined && exitCode !== 0 ? "exit_code" : "job_failed",
              exitCode !== undefined && exitCode !== 0
                ? `Subagent exited with code ${exitCode}`
                : "Background job failed",
            )
          : undefined,
      };
      const agentId = nonEmpty(job.agentId);
      if (this.applyJobCompletion(jobId, agentId, completion, at)) continue;
      if (agentId === undefined) {
        const run = this.runs.get(this.poolKey(jobId));
        if (run !== undefined)
          this.setPoolStatus(run, completionStatus(completion), completion.error, at);
      }
    }
  }

  private applyJobCompletion(
    jobId: string,
    agentId: string | undefined,
    completion: JobCompletion,
    at: number,
  ): boolean {
    for (const run of this.runs.values()) {
      for (const batch of run.batches.values()) {
        if (batch.batchId !== jobId) continue;
        if (agentId !== undefined && batch.agentId !== agentId) continue;
        this.applyBatchCompletion(run, batch, completion, at);
        return true;
      }
    }
    return false;
  }

  private applyBatchCompletion(
    run: PoolRun,
    batch: BatchState,
    completion: JobCompletion,
    at: number,
  ): void {
    let changed = false;
    if (isTerminalStatus(batch.status)) {
      if (completion.status === "failed" && batch.status !== "failed") {
        batch.status = "failed";
        changed = true;
      }
    } else {
      const status: TaskStatus =
        completion.status === "completed" && batch.failedItem !== undefined
          ? "failed"
          : completion.status;
      if (batch.status !== status) {
        batch.status = status;
        changed = true;
      }
    }
    if (
      completion.status === "completed" &&
      batch.status === "completed" &&
      batch.failedItem === undefined
    ) {
      if (batch.lastError?.code.startsWith("auto_retry") === true) {
        batch.lastError = undefined;
        changed = true;
      }
    } else if (completion.error !== undefined && batch.lastError === undefined) {
      batch.lastError = completion.error;
      if (completion.error.clipped) batch.clipped = true;
      changed = true;
    }
    if (isTerminalStatus(batch.status) && batch.completedAt === undefined) {
      batch.completedAt = Math.max(at, batch.startedAt ?? at);
      changed = true;
    }
    if (changed) this.touch(run);
  }

  private applyWorkpoolResultText(content: string, at: number): void {
    if (content.trim().length === 0) return;
    let currentPool: string | undefined;
    let currentRun: PoolRun | undefined;
    let currentBatch: BatchState | undefined;
    let currentTarget: TaskStatus | undefined;
    let currentLines: string[] = [];
    const finishSection = () => {
      if (currentRun !== undefined && currentBatch !== undefined && currentTarget !== undefined) {
        let error: ErrorInfo | undefined;
        if (currentTarget === "failed") {
          const message = currentLines.map((line) => line.trim()).find((line) => line.length > 0);
          error = errorInfo("batch_failed", message ?? "Workpool batch failed");
          if (error.clipped) currentBatch.clipped = true;
        }
        this.terminalizeBatch(currentRun, currentBatch, currentTarget, at, error);
      }
      currentRun = undefined;
      currentBatch = undefined;
      currentTarget = undefined;
      currentLines = [];
    };
    const findBatch = (pool: string | undefined, batchId: string, agentId: string) => {
      const runs = pool === undefined ? [...this.runs.values()] : [this.runs.get(pool)];
      for (const run of runs) {
        if (run === undefined) continue;
        for (const batch of run.batches.values()) {
          if (batch.batchId === batchId && batch.agentId === agentId) return { run, batch };
        }
      }
      return undefined;
    };
    for (const line of content.split(/\r?\n/u)) {
      const turn =
        /^Pool\s+`([^`]+)`\s+·\s+agent\s+`([^`]+)`\s+·\s+batch\s+`([^`]+)`\s+(running|completed|failed|cancelled)\b.*$/u.exec(
          line,
        );
      if (turn !== null) {
        finishSection();
        const pool = turn[1];
        const agentId = turn[2];
        const batchId = turn[3];
        const status = itemStatus(turn[4]);
        if (pool === undefined || agentId === undefined || batchId === undefined) continue;
        currentPool = this.poolKey(pool);
        const found = findBatch(currentPool, batchId, agentId);
        if (found !== undefined) {
          currentRun = found.run;
          currentBatch = found.batch;
          currentTarget = status !== undefined && isTerminalStatus(status) ? status : undefined;
        }
        continue;
      }
      const item = /^-\s+\[([^\]]+)\]\s+(queued|running|completed|failed|cancelled)\s+—/u.exec(
        line,
      );
      if (item !== null && currentRun !== undefined && currentBatch !== undefined) {
        const status = itemStatus(item[2]);
        if (status === "failed" && currentBatch.failedItem === undefined) {
          currentBatch.failedItem = errorInfo("item_failed", "Workpool item failed");
          this.touch(currentRun);
        }
        continue;
      }
      const header =
        /^##\s+(\S+)\s+·\s+agent\s+`([^`]+)`\s+·\s+(running|completed|failed|cancelled)\s*$/u.exec(
          line,
        );
      if (header !== null) {
        finishSection();
        const batchId = header[1];
        const agentId = header[2];
        const status = itemStatus(header[3]);
        if (batchId === undefined || agentId === undefined || status === undefined) continue;
        const found = findBatch(currentPool, batchId, agentId);
        if (found !== undefined) {
          currentRun = found.run;
          currentBatch = found.batch;
          currentTarget = isTerminalStatus(status) ? status : undefined;
        }
        continue;
      }
      const poolLine = /^Pool\s+`([^`]+)`\s+(.*)$/u.exec(line);
      if (poolLine !== null) {
        finishSection();
        const pool = poolLine[1];
        const rest = (poolLine[2] ?? "").trim().toLowerCase();
        if (pool !== undefined) {
          currentPool = this.poolKey(pool);
          const run = this.runs.get(currentPool);
          if (run !== undefined) {
            if (rest.startsWith("failed")) {
              this.setPoolStatus(run, "failed", errorInfo("pool_failed", line), at);
            } else if (rest.startsWith("cancelled") || rest.startsWith("canceled")) {
              this.setPoolStatus(run, "cancelled", undefined, at);
            } else if (rest.startsWith("completed") || rest.startsWith("drained")) {
              this.setPoolStatus(run, "completed", undefined, at);
            }
          }
        }
        continue;
      }
      if (
        currentBatch !== undefined &&
        !line.startsWith("Transcript:") &&
        !line.startsWith("Pool queue drained")
      )
        currentLines.push(line);
    }
    finishSection();
  }

  private observeSubagentEvent(event: PiRpcRecord, at: number): void {
    const payload = record(event.payload);
    const id = nonEmpty(payload.id);
    if (id === undefined) return;
    const worker = this.workerFor(id);
    if (worker === undefined) return;
    const child = record(payload.event);
    switch (nonEmpty(child.type)) {
      case "auto_retry_start":
        this.applyRetry(worker, child, "start", at);
        break;
      case "auto_retry_end":
        if (child.success === true) this.clearRetryError(worker);
        else {
          const active = this.activeBatch(worker);
          if (active !== undefined) {
            const error = errorInfo(
              "auto_retry_failed",
              typeof child.finalError === "string" && child.finalError.length > 0
                ? child.finalError
                : "Auto-retry failed",
            );
            this.terminalizeBatch(active.run, active.batch, "failed", at, error);
            worker.activeRunKey = undefined;
            worker.activeBatchKey = undefined;
            worker.status = "failed";
            worker.completedAt = Math.max(at, worker.startedAt ?? at);
            worker.lastError = error;
          }
        }
        break;
      case "tool_execution_start": {
        const callId = nonEmpty(child.toolCallId);
        if (callId !== undefined) this.recordToolOwner(callId, worker);
        if (nonEmpty(child.toolName) === "yield") {
          const error = nonEmpty(record(child.args ?? child.toolArgs).error);
          if (error !== undefined) this.setYieldError(worker, error);
        }
        break;
      }
      case "tool_execution_end": {
        if (nonEmpty(child.toolName) !== "yield") break;
        const details = record(record(child.result).details);
        const error = nonEmpty(details.error);
        if (error !== undefined) this.setYieldError(worker, error);
        else if (details.status === "aborted") this.setYieldError(worker, "Workpool item aborted");
        break;
      }
      case "message_end": {
        const message = record(child.message);
        const role = nonEmpty(message.role);
        if (role === "user") {
          const text = messageText(message);
          const parsed = parseOmpWorkpoolPrompt(text);
          if (parsed !== undefined) this.recordBatchEnvelope(worker, text, parsed, at);
        } else if (role === "assistant") {
          const modelRaw = nonEmpty(message.model);
          if (modelRaw !== undefined) {
            const provider = nonEmpty(message.provider);
            const bounded = boundedText(
              provider !== undefined && !modelRaw.startsWith(`${provider}/`)
                ? `${provider}/${modelRaw}`
                : modelRaw,
              modelBytes,
            );
            if (bounded.text.trim().length > 0 && worker.model !== bounded.text) {
              worker.model = bounded.text;
              const active = this.activeBatch(worker);
              if (active !== undefined && active.batch.model !== bounded.text) {
                active.batch.model = bounded.text;
                if (bounded.clipped) active.batch.clipped = true;
                this.touch(active.run);
              }
            }
          }
          if (message.stopReason === "error") {
            const errorMessage = nonEmpty(message.errorMessage);
            if (errorMessage !== undefined)
              this.setBatchError(worker, errorInfo("assistant_error", errorMessage));
          }
          if (Array.isArray(message.content)) {
            for (const part of message.content) {
              const block = record(part);
              if (block.type !== "toolCall") continue;
              const callId = nonEmpty(block.id);
              if (callId !== undefined) this.recordToolOwner(callId, worker);
              if (nonEmpty(block.name) !== "yield") continue;
              const args = block.arguments;
              if (args !== null && typeof args === "object" && !Array.isArray(args)) {
                const error = nonEmpty(record(args).error);
                if (error !== undefined) this.setYieldError(worker, error);
              }
            }
          }
        } else if (role === "toolResult" && nonEmpty(message.toolName) === "yield") {
          if (message.isError === true) break;
          const details = record(message.details);
          const error = nonEmpty(details.error);
          if (error !== undefined) this.setYieldError(worker, error);
          else if (details.status === "aborted")
            this.setYieldError(worker, "Workpool item aborted");
        }
        break;
      }
      default:
        break;
    }
    worker.lastEventTime = Math.max(worker.lastEventTime, at);
  }

  private recordToolOwner(callId: string, worker: WorkerState): void {
    const active = this.activeBatch(worker);
    if (active === undefined) return;
    const owner = { runKey: active.run.key, batchKey: active.batch.key };
    const previous = this.toolCallOwners.get(callId);
    const sameOwner =
      previous !== undefined &&
      previous.runKey === owner.runKey &&
      previous.batchKey === owner.batchKey;
    const ambiguous = previous === undefined ? false : previous.ambiguous || !sameOwner;
    if (previous !== undefined) this.toolCallOwners.delete(callId);
    this.toolCallOwners.set(callId, {
      runKey: previous?.runKey ?? owner.runKey,
      batchKey: previous?.batchKey ?? owner.batchKey,
      ambiguous,
    });
    this.bindPendingParents(callId);
    while (this.toolCallOwners.size > maxToolCalls) {
      const oldest = this.toolCallOwners.keys().next();
      if (oldest.done) break;
      this.toolCallOwners.delete(oldest.value);
    }
  }

  private setYieldError(worker: WorkerState, message: string): void {
    const active = this.activeBatch(worker) ?? this.latestBatch(worker);
    if (active === undefined) return;
    const error = errorInfo("item_failed", message);
    if (sameError(active.batch.failedItem, error)) return;
    active.batch.failedItem = error;
    if (error.clipped) active.batch.clipped = true;
    this.touch(active.run);
  }

  private setBatchError(worker: WorkerState, error: ErrorInfo): void {
    const active = this.activeBatch(worker);
    if (active === undefined || sameError(active.batch.lastError, error)) return;
    active.batch.lastError = error;
    if (error.clipped) active.batch.clipped = true;
    this.touch(active.run);
  }

  private terminalizeBatch(
    run: PoolRun,
    batch: BatchState,
    status: TaskStatus,
    at: number,
    error: ErrorInfo | undefined,
  ): void {
    let changed = false;
    if (isTerminalStatus(batch.status)) {
      if (status === "failed" && batch.status !== "failed") {
        batch.status = "failed";
        changed = true;
      }
    } else {
      const finalStatus: TaskStatus =
        status === "completed" && batch.failedItem !== undefined ? "failed" : status;
      if (batch.status !== finalStatus) {
        batch.status = finalStatus;
        changed = true;
      }
    }
    if (batch.status === "failed") {
      const failure =
        error ??
        batch.lastError ??
        batch.failedItem ??
        errorInfo("subagent_failed", "Subagent failed");
      if (!sameError(batch.lastError, failure)) {
        batch.lastError = failure;
        if (failure.clipped) batch.clipped = true;
        changed = true;
      }
    } else if (batch.status === "completed" && batch.lastError !== undefined) {
      batch.lastError = undefined;
      changed = true;
    }
    if (isTerminalStatus(batch.status) && batch.completedAt === undefined) {
      batch.completedAt = Math.max(at, batch.startedAt ?? at);
      changed = true;
    }
    if (changed) this.touch(run);
  }

  private buildGraph(
    run: PoolRun,
    parentSessionId: string,
  ): OrchestrationV2WorkflowGraph | undefined {
    const all = [...run.batches.values()].sort(
      (left, right) => left.order - right.order || left.nodeId.localeCompare(right.nodeId),
    );
    if (all.length === 0) return undefined;
    let truncated = false;
    const batches = all.length > maxNodes ? all.slice(all.length - maxNodes) : all;
    if (batches.length !== all.length) truncated = true;
    if (run.poolError?.clipped === true) truncated = true;
    for (const batch of batches) if (batch.clipped) truncated = true;
    const selected = new Map(batches.map((batch) => [batch.nodeId, batch]));
    const exportedOwnerNodes = new Map<string, Set<string>>();
    const ownerNodeIds = (ownerRun: PoolRun): Set<string> => {
      const existing = exportedOwnerNodes.get(ownerRun.key);
      if (existing !== undefined) return existing;
      const ids = this.exportedNodeIds(ownerRun);
      exportedOwnerNodes.set(ownerRun.key, ids);
      return ids;
    };
    const upstreamTaskFor = (
      batch: BatchState,
    ): { readonly runId: string; readonly nodeId: string } | undefined => {
      const owner = batch.parentOwner;
      if (owner === undefined || owner === "ambiguous" || owner.runKey === run.key)
        return undefined;
      const ownerRun = this.runs.get(owner.runKey);
      if (ownerRun === undefined) return undefined;
      const ownerBatch = ownerRun.batches.get(owner.batchKey);
      if (ownerBatch === undefined || ownerBatch === batch) return undefined;
      if (ownerBatch.order >= batch.order) return undefined;
      const runId = identity(ownerRun.runId);
      const nodeId = identity(ownerBatch.nodeId);
      if (runId === undefined || nodeId === undefined) return undefined;
      if (!ownerNodeIds(ownerRun).has(nodeId)) {
        truncated = true;
        return undefined;
      }
      return { runId, nodeId };
    };
    const nodes = batches.map((batch) => {
      const error = batch.lastError ?? batch.failedItem;
      const state: GraphNodeState =
        batch.status === "pending"
          ? "pending"
          : batch.status === "running"
            ? "running"
            : batch.status === "cancelled"
              ? "cancelled"
              : batch.status === "failed" || batch.failedItem !== undefined
                ? "failed"
                : "completed";
      const upstreamTask = upstreamTaskFor(batch);
      return {
        id: batch.nodeId,
        label: batch.label.trim().length > 0 ? batch.label : batch.batchId,
        prompt: batch.prompt,
        state,
        attempt: batch.attempt,
        ...(identity(batch.agentId) === undefined ? {} : { taskId: batch.agentId }),
        ...(upstreamTask === undefined ? {} : { upstreamTask }),
        ...(batch.model === undefined ? {} : { model: batch.model }),
        ...(batch.startedAt === undefined ? {} : { startedAt: batch.startedAt }),
        ...(batch.completedAt === undefined ? {} : { completedAt: batch.completedAt }),
        ...(batch.progress === undefined ? {} : { progress: batch.progress }),
        ...(error === undefined ? {} : { lastError: { code: error.code, message: error.message } }),
      } satisfies OrchestrationV2WorkflowGraph["nodes"][number];
    });
    const edges: Array<{ readonly from: string; readonly to: string }> = [];
    const edgeKeys = new Set<string>();
    const addEdge = (from: string, to: string): void => {
      if (from === to || !selected.has(from) || !selected.has(to)) return;
      const key = `${from}\0${to}`;
      if (edgeKeys.has(key)) return;
      if (edges.length >= maxEdges) {
        truncated = true;
        return;
      }
      edges.push({ from, to });
      edgeKeys.add(key);
    };
    const lastByAgent = new Map<string, BatchState>();
    for (const batch of batches) {
      const previous = lastByAgent.get(batch.agentId);
      if (previous !== undefined) addEdge(previous.nodeId, batch.nodeId);
      lastByAgent.set(batch.agentId, batch);
    }
    for (const batch of batches) {
      const owner = batch.parentOwner;
      if (owner === undefined || owner === "ambiguous" || owner.runKey !== run.key) continue;
      const ownerBatch = run.batches.get(owner.batchKey);
      if (ownerBatch !== undefined && ownerBatch.order < batch.order)
        addEdge(ownerBatch.nodeId, batch.nodeId);
    }
    const incoming = new Map<string, string[]>();
    for (const batch of batches) incoming.set(batch.nodeId, []);
    for (const edge of edges) incoming.get(edge.to)?.push(edge.from);
    const levels = new Map<string, number>();
    for (const batch of batches) {
      let level = 0;
      for (const pred of incoming.get(batch.nodeId) ?? [])
        level = Math.max(level, (levels.get(pred) ?? 0) + 1);
      levels.set(batch.nodeId, level);
    }
    const wavesMap = new Map<number, string[]>();
    for (const batch of batches) {
      const level = levels.get(batch.nodeId) ?? 0;
      const list = wavesMap.get(level) ?? [];
      list.push(batch.nodeId);
      wavesMap.set(level, list);
    }
    if (wavesMap.size > limits.waves) truncated = true;
    const waves = [...wavesMap.entries()]
      .sort((left, right) => left[0] - right[0])
      .slice(0, limits.waves)
      .map(([index, nodeIds]) => ({ index, nodeIds }));
    const states = nodes.map((node) => node.state);
    const running = states.some((state) => state === "running");
    const waiting = states.some((state) => state === "pending");
    const status: GraphRunStatus = running
      ? "running"
      : waiting
        ? states.every((state) => state === "pending")
          ? "pending"
          : "running"
        : run.poolStatus === "failed" || states.some((state) => state === "failed")
          ? "failed"
          : run.poolStatus === "cancelled" || states.some((state) => state === "cancelled")
            ? "cancelled"
            : "completed";
    const graph: OrchestrationV2WorkflowGraph = {
      schemaVersion: 1,
      runId: run.runId,
      parentSessionId,
      generation: 1,
      lastSeq: run.lastSeq,
      name: run.name,
      status,
      createdAt: run.createdAt,
      updatedAt: Math.max(run.updatedAt, run.createdAt),
      nodes,
      edges,
      waves,
      ...(truncated ? { truncated: true } : {}),
    };
    const decoded = decodeGraph(graph);
    return Option.isSome(decoded) ? decoded.value : undefined;
  }
}

function relationshipsChanged(
  previous: OrchestrationV2WorkflowGraph,
  next: OrchestrationV2WorkflowGraph,
): boolean {
  if (previous.edges.length !== next.edges.length) return true;
  for (let index = 0; index < previous.edges.length; index++) {
    const left = previous.edges[index];
    const right = next.edges[index];
    if (left?.from !== right?.from || left?.to !== right?.to) return true;
  }
  const previousTasks = new Map(previous.nodes.map((node) => [node.id, node.upstreamTask]));
  if (previousTasks.size !== next.nodes.length) return true;
  for (const node of next.nodes) {
    if (!previousTasks.has(node.id)) return true;
    const task = previousTasks.get(node.id);
    if (task?.runId !== node.upstreamTask?.runId || task?.nodeId !== node.upstreamTask?.nodeId)
      return true;
  }
  return false;
}

function completionStatus(completion: JobCompletion): PoolStatus {
  return completion.status === "failed"
    ? "failed"
    : completion.status === "cancelled"
      ? "cancelled"
      : "completed";
}
