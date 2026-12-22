import type { OrchestrationV2SubagentExecution } from "@t3tools/contracts";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import * as DateTime from "effect/DateTime";
import { ompRecord } from "./framing.ts";

type Usage = NonNullable<OrchestrationV2SubagentExecution["usage"]>;
type Activity = NonNullable<OrchestrationV2SubagentExecution["recentActivity"]>[number];
type ToolCallState = "pending" | "active" | "ended";
type ToolCall = {
  readonly tool: string;
  readonly object: string | undefined;
  readonly intent: string | undefined;
  readonly state: ToolCallState;
};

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

export function redactOmpSensitiveText(value: string): string {
  return value
    .replace(SENSITIVE_AUTH, "$1 [redacted]")
    .replace(SENSITIVE_URL_USERINFO, "$1[redacted]@")
    .replace(SENSITIVE_QUERY, "$1[redacted]")
    .replace(SENSITIVE_ASSIGNMENT, "$1[redacted]")
    .replace(SENSITIVE_TOKEN_PREFIX, "[redacted]")
    .replace(SENSITIVE_GITHUB_TOKEN, "[redacted]")
    .replace(SENSITIVE_AWS_KEY, "[redacted]");
}

function redactSensitive(value: string): string {
  return redactOmpSensitiveText(boundForRedaction(value));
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

const MAX_OBJECT_LENGTH = 64;
const MAX_OBJECT_SCAN = 256;
const SAFE_FILE_OBJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_SEARCH_OBJECT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const SAFE_BASH_TOKEN = /^[A-Za-z0-9_./-]+$/;
const SAFE_BASH_SEGMENT = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]*|\.|\.\.\.)$/;
const SAFE_BASH_COMMANDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["go", new Set(["test", "build", "vet", "list"])],
  ["cargo", new Set(["test", "build", "check"])],
  ["npm", new Set(["test", "run"])],
  ["pnpm", new Set(["test", "run"])],
  ["yarn", new Set(["test", "run"])],
  ["git", new Set(["status", "diff", "log"])],
]);
const SAFE_BASH_SINGLE = new Set(["pytest"]);

function looksLikeLongToken(value: string): boolean {
  if (value.length < 24) return false;
  return /^[A-Za-z0-9_-]{24,}$/.test(value) || /^[A-Fa-f0-9]{16,}$/.test(value);
}

function safeFileObject(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_OBJECT_SCAN || /\s/u.test(trimmed)) return undefined;
  if (/[?#&=;,%]/u.test(trimmed)) return undefined;
  const withoutSelector = trimmed.replace(/(?::raw|:\d[\d,+\-:]*)$/i, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(withoutSelector) && !/^[A-Za-z]:[\\/]/.test(withoutSelector))
    return undefined;
  const base = withoutSelector.split(/[\\/]/).pop() ?? "";
  if (base.length > MAX_OBJECT_LENGTH || !SAFE_FILE_OBJECT.test(base) || looksLikeLongToken(base))
    return undefined;
  return redactSensitive(base) === base ? base : undefined;
}

function safeSearchObject(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_OBJECT_LENGTH ||
    !SAFE_SEARCH_OBJECT.test(trimmed) ||
    looksLikeLongToken(trimmed) ||
    redactSensitive(trimmed) !== trimmed
  )
    return undefined;
  return trimmed;
}

function safeBashObject(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_OBJECT_SCAN ||
    /[\p{Cc}\p{Cf}"'`\\|&;<>(){}$!*=?#~%\n\r\t]/u.test(trimmed) ||
    redactSensitive(trimmed) !== trimmed
  )
    return undefined;
  const tokens = trimmed.split(/ +/u);
  const first = tokens[0];
  const second = tokens[1];
  if (first === undefined) return undefined;
  let args: readonly string[];
  let prefix: readonly string[];
  if (SAFE_BASH_SINGLE.has(first)) {
    args = tokens.slice(1);
    prefix = [first];
  } else if (second !== undefined && SAFE_BASH_COMMANDS.get(first)?.has(second) === true) {
    args = tokens.slice(2);
    prefix = [first, second];
  } else return undefined;
  if (args.length > 3) return undefined;
  for (const token of args) {
    if (
      token.length > 48 ||
      looksLikeLongToken(token) ||
      token.startsWith("-") ||
      token.startsWith("~") ||
      token.startsWith("/") ||
      /^[A-Za-z]:/.test(token) ||
      !SAFE_BASH_TOKEN.test(token)
    )
      return undefined;
    const segments = token.split("/");
    if (
      segments.some(
        (segment) => segment.length === 0 || segment === ".." || !SAFE_BASH_SEGMENT.test(segment),
      )
    )
      return undefined;
  }
  const object = [...prefix, ...args].join(" ");
  return object.length <= MAX_OBJECT_LENGTH ? object : undefined;
}

function rawString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

function toolObjectFromRawArgs(
  toolName: string,
  args: Record<string, unknown>,
): string | undefined {
  const tool = toolName.trim().toLowerCase();
  if (tool === "read" || tool === "write" || tool === "edit") {
    for (const key of ["path", "file_path"]) {
      const object = safeFileObject(rawString(args, key));
      if (object !== undefined) return object;
    }
    return undefined;
  }
  if (tool === "grep") {
    const pattern = safeSearchObject(rawString(args, "pattern"));
    if (pattern !== undefined) return pattern;
    for (const key of ["path", "file_path"]) {
      const object = safeFileObject(rawString(args, key));
      if (object !== undefined) return object;
    }
    return undefined;
  }
  if (tool === "bash") return safeBashObject(rawString(args, "command"));
  return undefined;
}

function toolObjectFromPreview(
  toolName: string,
  args: unknown,
  argsKey: unknown,
): string | undefined {
  if (args !== null && typeof args === "object" && !Array.isArray(args))
    return toolObjectFromRawArgs(toolName, ompRecord(args));
  if (typeof args !== "string") return undefined;
  const tool = toolName.trim().toLowerCase();
  const key = typeof argsKey === "string" ? argsKey : undefined;
  if (tool === "read" || tool === "write" || tool === "edit") {
    if (key !== undefined && key !== "path" && key !== "file_path") return undefined;
    return safeFileObject(args);
  }
  if (tool === "grep") {
    if (key === "pattern" || key === undefined) {
      const pattern = safeSearchObject(args);
      if (pattern !== undefined) return pattern;
      if (key === "pattern") return undefined;
    }
    if (key === "path" || key === "file_path" || key === undefined) return safeFileObject(args);
    return undefined;
  }
  if (tool === "bash") {
    if (key !== undefined && key !== "command") return undefined;
    return safeBashObject(args);
  }
  return undefined;
}

function toolSummary(
  name: unknown,
  intent: unknown,
  args?: unknown,
  argsKey?: unknown,
  fallbackObject?: string,
): string | undefined {
  const tool = label(name);
  if (!tool) return undefined;
  const object = toolObjectFromPreview(tool, args, argsKey) ?? fallbackObject ?? undefined;
  const detail = object ?? label(intent);
  return detail ? truncateUtf16(`${tool} · ${detail}`, MAX_LABEL).trimEnd() : tool;
}

export class OmpSubagentMessages {
  model: string | undefined;
  thinkingLevel: string | undefined;
  output: string | undefined;
  assistantCount = 0;
  tools: ReadonlyArray<Activity> = [];
  readonly usage: Partial<Record<keyof Usage, number>> = {};
  private readonly toolCalls = new Map<string, ToolCall>();
  private readonly toolResultIds = new Set<string>();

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
      const id = typeof message.toolCallId === "string" ? message.toolCallId : undefined;
      if (id !== undefined) {
        this.markToolEnded(id);
        if (this.toolResultIds.has(id)) return;
        this.toolResultIds.add(id);
        while (this.toolResultIds.size > 64) {
          const oldest = this.toolResultIds.values().next();
          if (oldest.done) break;
          this.toolResultIds.delete(oldest.value);
        }
      }
      const call = id !== undefined ? this.toolCalls.get(id) : undefined;
      const matched = call?.tool === tool ? call : undefined;
      const summary = toolSummary(tool, matched?.intent, undefined, undefined, matched?.object);
      if (!summary) return;
      this.tools = [
        activity(summary, message.timestamp, message.isError),
        ...this.tools.slice(0, 9),
      ];
      return;
    }
    if (message.role !== "assistant") return;
    this.assistantCount++;
    if (text.trim()) this.output = text.slice(0, 64_000);
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        const block = ompRecord(part);
        if (block.type !== "toolCall") continue;
        this.rememberToolCall(block.id, block.name, block.arguments, block.intent, false);
      }
    }
    const model = label(message.model);
    const provider = label(message.provider);
    if (model) {
      this.model = provider && !model.startsWith(`${provider}/`) ? `${provider}/${model}` : model;
    }
    this.addUsage(message.usage);
  }

  observeToolStart(event: PiRpcRecord) {
    this.rememberToolCall(
      event.toolCallId,
      event.toolName,
      event.toolArgs !== undefined ? event.toolArgs : event.args,
      event.intent,
      true,
    );
  }

  observeToolEnd(event: PiRpcRecord) {
    const id = typeof event.toolCallId === "string" ? event.toolCallId : undefined;
    if (id !== undefined) this.markToolEnded(id);
  }

  hasActiveTool(toolValue: unknown): boolean {
    const tool = label(toolValue);
    if (!tool) return false;
    return [...this.toolCalls.values()].some(
      (call) => call.tool === tool && call.state === "active",
    );
  }

  currentToolObject(toolValue: unknown): string | undefined {
    const tool = label(toolValue);
    if (!tool) return undefined;
    const matches = [...this.toolCalls.values()].filter((call) => call.tool === tool);
    const active = matches.filter((call) => call.state === "active");
    if (active.length === 1) return active[0]?.object;
    if (active.length > 1) return undefined;
    const pending = matches.filter((call) => call.state === "pending");
    return pending.length === 1 ? pending[0]?.object : undefined;
  }

  private markToolEnded(id: string) {
    const existing = this.toolCalls.get(id);
    if (existing !== undefined) this.toolCalls.set(id, { ...existing, state: "ended" });
  }

  private rememberToolCall(
    idValue: unknown,
    nameValue: unknown,
    argsValue: unknown,
    intentValue: unknown,
    active: boolean,
  ) {
    if (typeof idValue !== "string" || typeof nameValue !== "string") return;
    const tool = label(nameValue);
    if (!tool) return;
    const existing = this.toolCalls.get(idValue);
    const state: ToolCallState = active
      ? "active"
      : existing?.state === "active"
        ? "active"
        : "pending";
    this.toolCalls.delete(idValue);
    this.toolCalls.set(idValue, {
      tool,
      object: toolObjectFromRawArgs(tool, ompRecord(argsValue)),
      intent: label(intentValue),
      state,
    });
    while (this.toolCalls.size > 64) {
      const oldest = this.toolCalls.keys().next();
      if (oldest.done) break;
      this.toolCalls.delete(oldest.value);
    }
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
  const currentToolName = label(progress.currentTool);
  const streamingToolName = streaming?.kind === "call" ? label(streaming.tool) : undefined;
  const streamingFallbackObject =
    streaming !== undefined &&
    currentToolName !== undefined &&
    streamingToolName === currentToolName
      ? toolObjectFromPreview(currentToolName, streaming.args, streaming.argsKey)
      : undefined;
  const currentToolFallback =
    live?.currentToolObject(progress.currentTool) ??
    transcript?.currentToolObject(progress.currentTool) ??
    streamingFallbackObject;
  const currentTool = terminal
    ? undefined
    : (toolSummary(
        progress.currentTool,
        progress.currentToolIntent,
        progress.currentToolArgs,
        progress.currentToolArgsKey,
        currentToolFallback,
      ) ??
      (streaming?.kind === "call"
        ? toolSummary(streaming.tool, streaming.intent, streaming.args, streaming.argsKey)
        : undefined));
  const recentActivity: Activity[] = [];
  if (Array.isArray(progress.recentTools)) {
    for (let index = 0; index < Math.min(progress.recentTools.length, 10); index++) {
      const tool = ompRecord(progress.recentTools[index]);
      const summary = toolSummary(tool.tool, tool.intent, tool.args, tool.argsKey);
      if (summary) recentActivity.push(activity(summary, tool.endMs, tool.isError));
    }
  }
  const tools = recentActivity.length
    ? recentActivity
    : live?.tools.length
      ? live.tools
      : transcript?.tools;
  const percent = nonNegative(progress.completionPercent);
  const progressCost = nonNegative(progress.cost);
  const messageCost = messages?.usage.costUsd ?? transcript?.usage.costUsd;
  const usage: Usage = {
    ...(messages === transcript ? undefined : transcript?.usage),
    ...messages?.usage,
    workTokens: count(progress.tokens),
    requests: count(progress.requests),
    toolUses: count(progress.toolCount),
    contextTokens: count(progress.contextTokens),
    contextWindow: count(progress.contextWindow),
    durationMs: count(progress.durationMs),
    costUsd:
      progressCost === 0 && messageCost !== undefined ? messageCost : (progressCost ?? messageCost),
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
