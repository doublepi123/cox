import type { OrchestrationV2SubagentExecution } from "@t3tools/contracts";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import * as DateTime from "effect/DateTime";
import { ompRecord } from "./framing.ts";

type Usage = NonNullable<OrchestrationV2SubagentExecution["usage"]>;
type Activity = NonNullable<OrchestrationV2SubagentExecution["recentActivity"]>[number];

function label(value: unknown): string | undefined {
  return typeof value === "string" ? value.slice(0, 512).trim() || undefined : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function toolSummary(name: unknown, intent: unknown): string | undefined {
  const tool = label(name);
  const detail = label(intent);
  return tool && detail ? `${tool} · ${detail}`.slice(0, 512).trimEnd() : tool;
}

function activity(summary: string, timestamp: unknown, isError: unknown): Activity {
  const time = count(timestamp);
  return {
    summary,
    ...(time === undefined || time > 8_640_000_000_000_000
      ? {}
      : { at: DateTime.formatIso(DateTime.makeUnsafe(time)) }),
    ...(isError === true ? { isError: true } : {}),
  };
}

export class OmpSubagentMessages {
  model: string | undefined;
  thinkingLevel: string | undefined;
  output: string | undefined;
  assistantCount = 0;
  tools: ReadonlyArray<Activity> = [];
  readonly usage: Partial<Record<keyof Usage, number>> = {};

  readEntries(entries: unknown) {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      const record = ompRecord(entry);
      if (record.type === "thinking_level_change") {
        this.thinkingLevel = label(record.thinkingLevel) ?? label(record.configured);
      } else if (record.type === "model_change" && (!record.role || record.role === "default")) {
        this.model = label(record.model);
      }
    }
  }

  observe(message: PiRpcRecord, text: string) {
    if (message.role === "toolResult") {
      const tool = label(message.toolName);
      if (!tool) return;
      this.tools = [activity(tool, message.timestamp, message.isError), ...this.tools.slice(0, 9)];
      return;
    }
    if (message.role !== "assistant") return;
    this.assistantCount++;
    if (text.trim()) this.output = text.slice(0, 64_000);
    const model = label(message.model);
    const provider = label(message.provider);
    if (model) {
      this.model = provider && !model.startsWith(`${provider}/`) ? `${provider}/${model}` : model;
    }
    this.addUsage(message.usage);
  }

  addUsage(value: unknown) {
    const usage = ompRecord(value);
    this.add("inputTokens", count(usage.input));
    this.add("cachedInputTokens", count(usage.cacheRead));
    this.add("cacheWriteTokens", count(usage.cacheWrite));
    this.add("outputTokens", count(usage.output));
    this.add("reasoningOutputTokens", count(usage.reasoningTokens ?? usage.reasoning));
    this.add("totalTokens", count(usage.totalTokens));
    this.add("costUsd", nonNegative(ompRecord(usage.cost).total));
  }

  private add(key: keyof Usage, value: number | undefined) {
    if (value === undefined) return;
    const sum = (this.usage[key] ?? 0) + value;
    if (key === "costUsd" ? Number.isFinite(sum) : Number.isSafeInteger(sum)) this.usage[key] = sum;
  }
}

export function ompSubagentDetails(
  progress: PiRpcRecord,
  finished: boolean,
  live?: OmpSubagentMessages,
  transcript?: OmpSubagentMessages,
) {
  const messages =
    (transcript?.assistantCount ?? 0) > (live?.assistantCount ?? 0) ? transcript : live;
  const model =
    label(progress.resolvedModelIdentity) ??
    label(progress.resolvedModel) ??
    messages?.model ??
    transcript?.model ??
    live?.model;
  const thinkingLevel = label(progress.resolvedThinkingLevel) ?? transcript?.thinkingLevel;
  const streaming = finished ? undefined : ompRecord(progress.streaming);
  const currentTool = finished
    ? undefined
    : (toolSummary(progress.currentTool, progress.currentToolIntent) ??
      (streaming?.kind === "call" ? toolSummary(streaming.tool, streaming.intent) : undefined));
  const recentActivity: Activity[] = [];
  if (Array.isArray(progress.recentTools)) {
    for (let index = 0; index < Math.min(progress.recentTools.length, 10); index++) {
      const tool = ompRecord(progress.recentTools[index]);
      const summary = toolSummary(tool.tool, tool.intent);
      if (summary) recentActivity.push(activity(summary, tool.endMs, tool.isError));
    }
  }
  const tools = recentActivity.length
    ? recentActivity
    : live?.tools.length
      ? live.tools
      : transcript?.tools;
  const percent = nonNegative(progress.completionPercent);
  const usage: Usage = {
    ...(messages === transcript ? undefined : transcript?.usage),
    ...messages?.usage,
    workTokens: count(progress.tokens),
    requests: count(progress.requests),
    toolUses: count(progress.toolCount),
    contextTokens: count(progress.contextTokens),
    contextWindow: count(progress.contextWindow),
    durationMs: count(progress.durationMs),
    costUsd: nonNegative(progress.cost) ?? messages?.usage.costUsd ?? transcript?.usage.costUsd,
  };
  const execution: OrchestrationV2SubagentExecution = {
    thinkingLevel,
    isFallback:
      typeof progress.resolvedModelIsFallback === "boolean"
        ? progress.resolvedModelIsFallback
        : undefined,
    completionPercent: percent !== undefined && percent <= 100 ? percent : undefined,
    streaming:
      streaming?.kind === "thinking" || streaming?.kind === "text" || streaming?.kind === "call"
        ? streaming.kind
        : undefined,
    currentTool,
    recentActivity: tools?.length ? tools : undefined,
    usage: Object.values(usage).some((value) => value !== undefined) ? usage : undefined,
  };
  const stage =
    label(progress.stage) ?? label(progress.currentToolIntent) ?? label(progress.lastIntent);
  let output = finished ? messages?.output : undefined;
  if (!output && Array.isArray(progress.recentOutput)) {
    output = progress.recentOutput
      .filter((line): line is string => typeof line === "string")
      .reverse()
      .join("\n");
  }
  return {
    model,
    progress: stage ?? currentTool,
    execution: Object.values(execution).some((value) => value !== undefined)
      ? execution
      : undefined,
    output: output || messages?.output || live?.output || transcript?.output || "",
  };
}
