import { type PiRpcConnection, type PiRpcRecord } from "@t3tools/provider-pi/server";
import type { ProviderNativeSubagentTranscript } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ompRecord } from "./framing.ts";
import { OmpSubagentMessages, ompSubagentDetails } from "./subagentExecution.ts";
import { OmpWorkflow } from "./workflow.ts";

const RecordSchema = Schema.Record(Schema.String, Schema.Unknown);
const Agent = Schema.Struct({
  id: Schema.String,
  agent: Schema.String,
  status: Schema.Literals(["pending", "running", "completed", "failed", "aborted"]),
  sessionFile: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  task: Schema.optional(Schema.String),
  assignment: Schema.optional(Schema.String),
  parentToolCallId: Schema.optional(Schema.String),
  lastUpdate: Schema.optional(Schema.Number),
  progress: Schema.optional(RecordSchema),
});
const decodeAgents = Schema.decodeUnknownSync(Schema.Struct({ subagents: Schema.Array(Agent) }));
const decodeRoster = Schema.decodeUnknownOption(Schema.Struct({ subagents: Schema.Array(Agent) }));
export type OmpSubagent = typeof Agent.Type;
export function readOmpSubagents(value: unknown): ReadonlyArray<OmpSubagent> | undefined {
  const parsed = decodeRoster(value);
  return Option.isSome(parsed) ? parsed.value.subagents : undefined;
}
const decodeAgent = Schema.decodeUnknownOption(Agent);
const Page = Schema.Struct({
  sessionFile: Schema.String,
  fromByte: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  nextByte: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  reset: Schema.Boolean,
  messages: Schema.Array(RecordSchema),
  entries: Schema.optional(Schema.Unknown),
});
const decodePage = Schema.decodeUnknownSync(Page);
const decodePageOption = Schema.decodeUnknownOption(Page);
export type OmpSubagentMessagePage = typeof Page.Type;
export function readOmpSubagentMessagePage(value: unknown): OmpSubagentMessagePage | undefined {
  const parsed = decodePageOption(value);
  return Option.isSome(parsed) ? parsed.value : undefined;
}

export function ompSubagentMessageText(message: PiRpcRecord): string {
  if (message.stopReason === "error" && typeof message.errorMessage === "string")
    return message.errorMessage;
  if (typeof message.content === "string") return message.content;
  return Array.isArray(message.content)
    ? message.content
        .map((part) => {
          const block = ompRecord(part);
          return block.type === "text" || block.type === undefined ? block.text : undefined;
        })
        .filter((value): value is string => typeof value === "string")
        .join("\n")
    : "";
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function clearCurrentTool(progress: PiRpcRecord | undefined) {
  if (progress === undefined) return undefined;
  const {
    currentTool: _currentTool,
    currentToolArgs: _currentToolArgs,
    currentToolArgsKey: _currentToolArgsKey,
    currentToolIntent: _currentToolIntent,
    currentToolStartMs: _currentToolStartMs,
    currentToolCommands: _currentToolCommands,
    ...rest
  } = progress;
  return rest;
}

function mergeProgress(previous: PiRpcRecord | undefined, next: PiRpcRecord | undefined) {
  if (previous === undefined || next === undefined) return next ?? previous;
  const progress = { ...next };
  for (const key of [
    "tokens",
    "toolCount",
    "requests",
    "cost",
    "durationMs",
    "recentTools",
    "recentOutput",
    "stage",
    "lastIntent",
    "completionPercent",
  ]) {
    progress[key] ??= previous[key];
  }
  const changedModel =
    next.resolvedModelIdentity !== undefined
      ? next.resolvedModelIdentity !== previous.resolvedModelIdentity
      : next.resolvedModel !== undefined && next.resolvedModel !== previous.resolvedModel;
  if (!changedModel) {
    for (const key of [
      "resolvedModelIdentity",
      "resolvedModel",
      "resolvedThinkingLevel",
      "resolvedModelIsFallback",
      "contextTokens",
      "contextWindow",
    ]) {
      progress[key] ??= previous[key];
    }
  }
  return progress;
}

export class OmpSubagents {
  private generation = 0;
  private readonly agents = new Map<string, typeof Agent.Type>();
  private readonly startedAt = new Map<string, number>();
  private readonly completedAt = new Map<string, number>();
  private readonly lifecycleStarts = new Map<string, number>();
  private readonly live = new Map<string, OmpSubagentMessages>();
  private readonly workflow = new OmpWorkflow();
  private readonly transcripts = new Map<
    string,
    {
      readonly entries: ProviderNativeSubagentTranscript["entries"][number][];
      messages: OmpSubagentMessages;
      nextByte: number;
      truncated: boolean;
    }
  >();

  reset() {
    this.generation++;
    this.agents.clear();
    this.startedAt.clear();
    this.completedAt.clear();
    this.lifecycleStarts.clear();
    this.live.clear();
    this.transcripts.clear();
    this.workflow.reset();
  }

  observeWorkflow(event: PiRpcRecord, now: number): boolean {
    return this.workflow.observe(event, now);
  }

  startedAfter(id: string, requestedAt: number): boolean {
    if (!Number.isFinite(requestedAt)) return false;
    const started = this.lifecycleStarts.get(id);
    return started !== undefined && started > requestedAt;
  }

  retainedTerminal(id: string) {
    const agent = this.agents.get(id);
    return agent && agent.status !== "pending" && agent.status !== "running" ? agent : undefined;
  }

  private recordLifecycleStart(id: string, updatedAt: number) {
    const current = this.agents.get(id);
    const terminal =
      current !== undefined && ["completed", "failed", "aborted"].includes(current.status);
    if (terminal && current.lastUpdate !== undefined && updatedAt <= current.lastUpdate) return;
    const previousStarted = this.startedAt.get(id);
    if (previousStarted === undefined || updatedAt >= previousStarted) {
      this.startedAt.set(id, updatedAt);
      if (terminal || (previousStarted !== undefined && updatedAt > previousStarted))
        this.completedAt.delete(id);
    }
    const previousLifecycle = this.lifecycleStarts.get(id);
    if (previousLifecycle === undefined || updatedAt >= previousLifecycle) {
      this.lifecycleStarts.delete(id);
      this.lifecycleStarts.set(id, updatedAt);
      while (this.lifecycleStarts.size > 512) {
        const oldest = this.lifecycleStarts.keys().next();
        if (oldest.done) break;
        this.lifecycleStarts.delete(oldest.value);
      }
    }
  }

  observe(event: PiRpcRecord, updatedAt: number) {
    const payload = ompRecord(event.payload);
    const progress = ompRecord(payload.progress);
    const id = event.type === "subagent_progress" ? progress.id : payload.id;
    if (typeof id !== "string") return;
    const previous = this.agents.get(id);
    if (previous === undefined && payload.status !== "started") return;
    if (event.type === "subagent_lifecycle" && payload.status === "started")
      this.recordLifecycleStart(id, updatedAt);
    if (
      previous?.sessionFile !== undefined &&
      payload.sessionFile !== undefined &&
      previous.sessionFile !== payload.sessionFile
    )
      return;
    if (event.type === "subagent_event" && previous !== undefined) {
      const native = ompRecord(payload.event);
      const messages = this.live.get(id) ?? new OmpSubagentMessages();
      let finishedTool: string | undefined;
      if (native.type === "message_end") {
        const message = ompRecord(native.message);
        if (message.role !== "assistant" && message.role !== "toolResult") return;
        messages.observe(
          message,
          message.role === "assistant" ? ompSubagentMessageText(message) : "",
        );
        if (message.role === "toolResult" && typeof message.toolName === "string")
          finishedTool = message.toolName;
      } else if (native.type === "tool_execution_start") {
        messages.observeToolStart(native);
      } else if (native.type === "tool_execution_end") {
        messages.observeToolEnd(native);
        if (typeof native.toolName === "string") finishedTool = native.toolName;
      } else {
        return;
      }
      this.live.set(id, messages);
      const currentTool = ompRecord(previous.progress).currentTool;
      const staleCurrentTool =
        finishedTool !== undefined &&
        currentTool === finishedTool &&
        !messages.hasActiveTool(finishedTool);
      const updated: OmpSubagent = {
        ...previous,
        lastUpdate: updatedAt,
        ...(staleCurrentTool ? { progress: clearCurrentTool(previous.progress) } : {}),
      };
      this.agents.set(id, updated);
      return updated;
    }
    const parsed = decodeAgent({
      ...previous,
      ...payload,
      id,
      description:
        nonEmpty(payload.description) ?? nonEmpty(progress.description) ?? previous?.description,
      task: nonEmpty(payload.task) ?? nonEmpty(progress.task) ?? previous?.task,
      assignment:
        nonEmpty(payload.assignment) ?? nonEmpty(progress.assignment) ?? previous?.assignment,
      progress: mergeProgress(
        previous?.progress,
        event.type === "subagent_progress" ? progress : undefined,
      ),
      status:
        payload.status === "started"
          ? "running"
          : (progress.status ?? payload.status ?? previous?.status),
      lastUpdate: updatedAt,
    });
    if (parsed._tag === "Some") {
      const wasTerminal =
        previous !== undefined && ["completed", "failed", "aborted"].includes(previous.status);
      const isTerminal = ["completed", "failed", "aborted"].includes(parsed.value.status);
      if (
        wasTerminal &&
        !isTerminal &&
        previous?.lastUpdate !== undefined &&
        parsed.value.lastUpdate !== undefined &&
        parsed.value.lastUpdate <= previous.lastUpdate
      )
        return;
      this.agents.set(id, parsed.value);
      if (
        ["completed", "failed", "aborted"].includes(parsed.value.status) &&
        !this.completedAt.has(id)
      )
        this.completedAt.set(id, updatedAt);
    }
    while (this.agents.size > 256) {
      const oldest = this.agents.keys().next();
      if (oldest.done) break;
      this.agents.delete(oldest.value);
      this.startedAt.delete(oldest.value);
      this.completedAt.delete(oldest.value);
      this.live.delete(oldest.value);
      this.transcripts.delete(oldest.value);
    }
    return Option.getOrUndefined(parsed);
  }

  snapshot(nativeThreadId: string, changed?: OmpSubagent): PiRpcRecord {
    return {
      type: "t3.native_subagents",
      nativeThreadId,
      details: {
        results: [
          ...(changed ? [changed] : [...this.agents.values()]).map((agent) => {
            const finished = !["pending", "running"].includes(agent.status);
            const progress = agent.progress ?? {};
            const transcript = this.transcripts.get(agent.id);
            const { output, ...details } = ompSubagentDetails(
              progress,
              finished,
              this.live.get(agent.id),
              transcript?.messages,
            );
            const startedAt = this.startedAt.get(agent.id);
            const completedAt = this.completedAt.get(agent.id);
            return {
              nativeTaskId: `${nativeThreadId}/${agent.id}`,
              taskRef: agent.id,
              childSessionId: agent.sessionFile,
              agent: agent.agent,
              ...(agent.description?.trim() ? { description: agent.description.trim() } : {}),
              task:
                nonEmpty(agent.assignment) ??
                nonEmpty(agent.task) ??
                nonEmpty(agent.description) ??
                agent.id,
              status: agent.status === "aborted" ? "cancelled" : agent.status,
              finished,
              stopReason:
                agent.status === "aborted"
                  ? "aborted"
                  : agent.status === "failed"
                    ? "error"
                    : "stop",
              ...(startedAt !== undefined
                ? { startedAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt)) }
                : {}),
              ...(completedAt !== undefined
                ? {
                    completedAt: DateTime.formatIso(DateTime.makeUnsafe(completedAt)),
                  }
                : {}),
              ...(agent.lastUpdate === undefined
                ? {}
                : { updatedAt: DateTime.formatIso(DateTime.makeUnsafe(agent.lastUpdate)) }),
              ...details,
              messages: [{ role: "assistant", content: [{ type: "text", text: output }] }],
              ...(transcript === undefined
                ? {}
                : { transcript: { entries: transcript.entries, truncated: transcript.truncated } }),
            };
          }),
          ...this.workflow.snapshotResults(nativeThreadId),
        ],
      },
    };
  }

  refresh = Effect.fnUntraced(function* (this: OmpSubagents, request: PiRpcConnection["request"]) {
    const generation = this.generation;
    const roster = decodeAgents(yield* request({ type: "get_subagents" }));
    if (generation !== this.generation) return;
    for (const agent of roster.subagents) {
      const previous = this.agents.get(agent.id);
      const previousTerminal =
        previous !== undefined && ["completed", "failed", "aborted"].includes(previous.status);
      if (
        previous !== undefined &&
        previous.lastUpdate !== undefined &&
        agent.lastUpdate !== undefined &&
        (agent.lastUpdate < previous.lastUpdate ||
          (previousTerminal && agent.lastUpdate <= previous.lastUpdate))
      )
        continue;
      if (
        previous?.sessionFile !== undefined &&
        agent.sessionFile !== undefined &&
        previous.sessionFile !== agent.sessionFile
      )
        continue;
      this.agents.set(agent.id, {
        ...previous,
        ...agent,
        description: nonEmpty(agent.description) ?? previous?.description,
        task: nonEmpty(agent.task) ?? previous?.task,
        assignment: nonEmpty(agent.assignment) ?? previous?.assignment,
        progress: mergeProgress(previous?.progress, agent.progress),
      });
    }
    this.workflow.observeRoster(roster.subagents);
    for (const agent of [...this.agents.values()].slice(-32)) {
      if (agent.sessionFile === undefined) continue;
      const transcript = this.transcripts.get(agent.id) ?? {
        entries: [],
        messages: new OmpSubagentMessages(),
        nextByte: 0,
        truncated: false,
      };
      if (transcript.truncated) continue;
      for (let pageIndex = 0; pageIndex < 16; pageIndex++) {
        const page = decodePage(
          yield* request({
            type: "get_subagent_messages",
            subagentId: agent.id,
            fromByte: transcript.nextByte,
          }),
        );
        if (generation !== this.generation) return;
        if (page.sessionFile !== agent.sessionFile) break;
        if (page.reset) {
          this.live.delete(agent.id);
          transcript.entries.length = 0;
          transcript.messages = new OmpSubagentMessages();
          transcript.nextByte = 0;
        }
        if (page.fromByte !== transcript.nextByte || page.nextByte < page.fromByte) break;
        transcript.messages.readEntries(page.entries);
        let characters = transcript.entries.reduce(
          (sum, entry) => sum + entry.text.length + (entry.toolName?.length ?? 0),
          0,
        );
        for (const message of page.messages) {
          if (message.role !== "assistant" && message.role !== "toolResult") continue;
          const text = ompSubagentMessageText(message);
          transcript.messages.observe(message, text);
          if (transcript.truncated) continue;
          const toolName =
            typeof message.toolName === "string" ? message.toolName.slice(0, 256) : undefined;
          if (message.role === "toolResult" && !toolName?.trim()) continue;
          characters += text.length + (toolName?.length ?? 0);
          if (transcript.entries.length >= 200 || characters > 48_000) {
            transcript.truncated = true;
            continue;
          }
          transcript.entries.push({
            index: transcript.entries.length,
            kind:
              message.role === "toolResult"
                ? "tool"
                : message.stopReason === "error"
                  ? "error"
                  : "assistant",
            text,
            ...(toolName === undefined ? {} : { toolName, isError: message.isError === true }),
          });
        }
        const previous = transcript.nextByte;
        transcript.nextByte = page.nextByte;
        if (transcript.truncated || previous === page.nextByte) break;
        if (pageIndex === 15) transcript.truncated = true;
      }
      this.transcripts.set(agent.id, transcript);
    }
  });
}
