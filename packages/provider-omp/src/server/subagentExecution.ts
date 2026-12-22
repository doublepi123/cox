import type { OrchestrationV2SubagentExecution } from "@t3tools/contracts";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import * as DateTime from "effect/DateTime";
import { ompRecord } from "./framing.ts";

type Usage = NonNullable<OrchestrationV2SubagentExecution["usage"]>;
type Activity = NonNullable<OrchestrationV2SubagentExecution["recentActivity"]>[number];

const MAX_LABEL = 512;
const MAX_SCAN = MAX_LABEL * 8;
const SENSITIVE_ASSIGNMENT =
  /\b((?:[A-Za-z0-9_]*?(?:API[_-]?KEY|ACCESS[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE[_-]?KEY|CREDENTIAL)[A-Za-z0-9_]*)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const SENSITIVE_QUERY =
  /([?&](?:access_token|token|api[_-]?key|apikey|key|secret|password|passwd|signature|sig)=)[^&#\s]+/gi;
const SENSITIVE_AUTH = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)([^\s/@]+)@/gi;
const SENSITIVE_TOKEN_PREFIX = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/g;
const SENSITIVE_GITHUB_TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g;
const SENSITIVE_AWS_KEY = /\bAKIA[0-9A-Z]{16}\b/g;

function truncateUtf16(value: string, max: number): string {
  if (value.length <= max) return value;
  const last = value.charCodeAt(max - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

function boundForRedaction(value: string): string {
  if (value.length <= MAX_SCAN) return value;
  const prefix = value.slice(0, MAX_SCAN);
  const authority = /[a-z][a-z0-9+.-]*:\/\/[^\s/?#]*$/i.exec(prefix)?.[0];
  if (authority === undefined) return prefix;
  const target = authority.slice(authority.indexOf("://") + 3);
  return target.length > 0 && !target.includes("@") ? `${prefix}@` : prefix;
}

function redactSensitive(value: string): string {
  return value
    .replace(SENSITIVE_AUTH, "$1 [redacted]")
    .replace(SENSITIVE_URL_USERINFO, "$1[redacted]@")
    .replace(SENSITIVE_QUERY, "$1[redacted]")
    .replace(SENSITIVE_ASSIGNMENT, "$1[redacted]")
    .replace(SENSITIVE_TOKEN_PREFIX, "[redacted]")
    .replace(SENSITIVE_GITHUB_TOKEN, "[redacted]")
    .replace(SENSITIVE_AWS_KEY, "[redacted]");
}

function label(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const bounded = boundForRedaction(value)
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();
  const cleaned = redactSensitive(bounded);
  const truncated = truncateUtf16(cleaned, MAX_LABEL).trim();
  return truncated || undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function toolSummary(name: unknown, intent: unknown): string | undefined {
  const tool = label(name);
  if (!tool) return undefined;
  const detail = label(intent);
  return detail ? truncateUtf16(`${tool} · ${detail}`, MAX_LABEL).trimEnd() : tool;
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
  const progressStatus = typeof progress.status === "string" ? progress.status : undefined;
  const terminal =
    finished ||
    progressStatus === "completed" ||
    progressStatus === "failed" ||
    progressStatus === "aborted";
  const streaming = terminal ? undefined : ompRecord(progress.streaming);
  const currentTool = terminal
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
  if (!output && progressStatus === "failed") {
    const errorMessage = label(ompRecord(progress.retryFailure).errorMessage);
    if (errorMessage !== undefined) output = errorMessage;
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
