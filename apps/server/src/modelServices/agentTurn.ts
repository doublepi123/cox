import {
  ModelServiceError,
  resolveProjectProviderInstanceEnabled,
  type MemoryAgent,
  type ModelServiceModel,
  type ModelServiceProtocol,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  modelServiceCandidateProtocols,
  resolveModelServiceSelectionTarget,
} from "@t3tools/shared/modelServices";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type {
  AgentCall,
  AgentGenerate,
  AgentRequest,
  AgentResponse,
  AgentRound,
  AgentTool,
  GatewayGenerate,
  GatewayReply,
} from "./agentGeneration.ts";
import { AgentGenerationError } from "./agentGenerationError.ts";

type OptionalField = "text" | "reasoning";
type PreparedBase = {
  readonly protocol: ModelServiceProtocol;
  readonly capture: boolean;
  readonly tools: readonly AgentTool[] | undefined;
  readonly reasoningLevel: string | undefined;
  readonly serviceTier: string | undefined;
  readonly maxTokens: number;
};
type Prepared =
  | (PreparedBase & { readonly protocol: "openai-responses"; readonly responsesInput: unknown })
  | (PreparedBase & { readonly protocol: "openai-chat"; readonly chatMessages: readonly unknown[] })
  | (PreparedBase & {
      readonly protocol: "anthropic-messages";
      readonly anthropicMessages: readonly unknown[];
    })
  | (PreparedBase & { readonly protocol: "gemini"; readonly geminiContents: readonly unknown[] });
type ResolvedGeneration = {
  readonly agent: MemoryAgent;
  readonly model: ModelServiceModel;
  readonly protocol: ModelServiceProtocol;
  readonly driver: string;
  readonly defaultReasoning: string | undefined;
  readonly secrets: readonly string[];
};
type ReasoningPart = {
  readonly type: string;
  readonly text?: string;
};
type ResponsesReplayItem =
  | {
      readonly type: "reasoning";
      readonly id?: string;
      readonly summary?: readonly ReasoningPart[];
      readonly content?: readonly ReasoningPart[];
      readonly encrypted_content?: string;
    }
  | {
      readonly type: "function_call";
      readonly id?: string;
      readonly call_id: string;
      readonly name: string;
      readonly arguments: string;
    };
type AnthropicThinking =
  | { readonly type: "thinking"; readonly thinking: string; readonly signature: string }
  | { readonly type: "redacted_thinking"; readonly data: string };
type GeminiReplayPart =
  | {
      readonly text: string;
      readonly thought?: boolean;
      readonly thoughtSignature?: string;
    }
  | {
      readonly functionCall: {
        readonly name: string;
        readonly args: Record<string, unknown>;
        readonly id?: string;
      };
      readonly thoughtSignature?: string;
    };
type Replay =
  | {
      readonly protocol: "openai-responses";
      readonly data: { readonly items: readonly ResponsesReplayItem[] };
    }
  | {
      readonly protocol: "openai-chat";
      readonly data: {
        readonly text: string | null;
        readonly reasoning?: {
          readonly field: "reasoning_content" | "reasoning";
          readonly text: string;
        };
      };
    }
  | {
      readonly protocol: "anthropic-messages";
      readonly data: { readonly text: string; readonly thinking: readonly AnthropicThinking[] };
    }
  | {
      readonly protocol: "gemini";
      readonly data: { readonly parts: readonly GeminiReplayPart[] };
    };

const trustedReplays = new WeakMap<object, Replay>();

function replayOf(replay: Replay): unknown {
  trustedReplays.set(replay, replay);
  return replay;
}

function replayFor(round: AgentRound): Replay | undefined {
  if (round.replay === undefined) return undefined;
  const replay =
    typeof round.replay === "object" && round.replay !== null
      ? trustedReplays.get(round.replay)
      : undefined;
  if (!replay) failValidation();
  return replay;
}

const MAX_OUTPUT_TOKENS = 2_048;
const MAX_REASONING_OUTPUT_TOKENS = 8_192;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_CALL_ID_LENGTH = 512;
const MAX_TOOL_NAME_LENGTH = 128;
const CAPTURE_TIMEOUT = "20 seconds";
const MAINTENANCE_TIMEOUT = "60 seconds";
const CHAT_COMPLETION_BUDGET_MODEL = /^(?:gpt-[5-9]|o[0-9])(?:[.-]|$)/i;
const REASONING_OPTION_IDS = [
  "reasoningEffort",
  "reasoning_effort",
  "effort",
  "thinking",
  "variant",
] as const;
const GEMINI_SAFETY_REASONS: Readonly<Record<string, true>> = {
  SAFETY: true,
  RECITATION: true,
  BLOCKLIST: true,
  PROHIBITED_CONTENT: true,
  SPII: true,
  IMAGE_SAFETY: true,
  LANGUAGE: true,
};

const encoder = new TextEncoder();
const utf8Bytes = (value: string) => encoder.encode(value).length;
const isModelServiceError = Schema.is(ModelServiceError);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isWellFormedString(value: string): boolean {
  return value.isWellFormed() && !value.includes("\0");
}

function failValidation(): never {
  throw new AgentGenerationError("validation_rejected");
}

function protocolError(
  code: AgentGenerationError["code"],
  protocol: ModelServiceProtocol,
  reason?: "max_output_tokens" | "content_filter" | "other",
): AgentGenerationError {
  return new AgentGenerationError(code, reason === undefined ? { protocol } : { protocol, reason });
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  if (!host.startsWith("127.")) return false;
  const parts = host.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function assertAllowedModelUrl(url: URL, protocol: ModelServiceProtocol): void {
  if (url.protocol === "https:") return;
  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) return;
  throw new AgentGenerationError("model_unavailable", { protocol });
}

function isBenignHeaderValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/^(?:true|false|yes|no|on|off|null|undefined|none|enabled|disabled)$/i.test(trimmed))
    return true;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed);
}

function addSecret(values: Set<string>, value: string): void {
  const trimmed = value.trim();
  if (!trimmed) return;
  values.add(value);
  if (trimmed !== value) values.add(trimmed);
}

function configuredSecrets(services: ServerSettings["modelServices"]): readonly string[] {
  const values = new Set<string>();
  for (const service of Object.values(services)) {
    if (!service) continue;
    if (typeof service.apiKey === "string" && service.apiKey.trim().length > 0)
      addSecret(values, service.apiKey);
    for (const channel of service.staticChannels ?? []) addSecret(values, channel.apiKey);
    for (const secret of Object.values(service.driver?.secrets ?? {}))
      if (typeof secret === "string") addSecret(values, secret);
    for (const [name, value] of Object.entries(service.headers ?? {})) {
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (!trimmed || isBenignHeaderValue(trimmed)) continue;
      addSecret(values, value);
      const match = /^([A-Za-z][A-Za-z0-9_-]*)\s+(.+)$/.exec(trimmed);
      if (!match?.[2]) continue;
      const scheme = match[1]!.toLowerCase();
      const token = match[2]!.trim();
      if (!token || isBenignHeaderValue(token)) continue;
      if (
        name.toLowerCase().includes("authorization") ||
        ["bearer", "basic", "digest", "token", "apikey", "api-key", "negotiate"].includes(scheme)
      )
        addSecret(values, token);
    }
  }
  return [...values];
}

function includesSecret(value: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => value.includes(secret));
}

function resolveGeneration(
  agent: MemoryAgent,
  settings: ServerSettings,
  projectId?: ProjectId,
): ResolvedGeneration {
  const service = Object.hasOwn(settings.modelServices, agent.serviceId)
    ? settings.modelServices[agent.serviceId]
    : undefined;
  if (!service || !service.enabled) throw new AgentGenerationError("model_unavailable");
  const instance = Object.hasOwn(settings.providerInstances, agent.modelSelection.instanceId)
    ? settings.providerInstances[agent.modelSelection.instanceId]
    : undefined;
  const binding = instance?.modelService;
  if (
    !instance ||
    !binding ||
    !resolveProjectProviderInstanceEnabled(
      settings,
      projectId ?? null,
      agent.modelSelection.instanceId,
    )
  )
    throw new AgentGenerationError("agent_unavailable");
  const target = resolveModelServiceSelectionTarget(settings, agent.modelSelection);
  if (!target) throw new AgentGenerationError("agent_unavailable");
  if (
    target.ref.serviceId !== agent.serviceId ||
    target.ref.modelId !== agent.modelId ||
    target.service.revision !== agent.serviceRevision
  )
    throw new AgentGenerationError("source_changed");
  const protocol = modelServiceCandidateProtocols(target.service, target.model)[0];
  if (!protocol || target.model.available === false)
    throw new AgentGenerationError("model_unavailable", protocol === undefined ? {} : { protocol });
  if (!(target.service.driver !== undefined && target.service.baseUrl === "")) {
    let url: URL;
    try {
      url = new URL(target.service.baseUrl);
    } catch {
      throw new AgentGenerationError("model_unavailable", { protocol });
    }
    assertAllowedModelUrl(url, protocol);
  }
  return {
    agent,
    model: target.model,
    protocol,
    driver: instance.driver,
    defaultReasoning: binding.defaultReasoning,
    secrets: configuredSecrets(settings.modelServices),
  };
}

function optionValues(
  selection: MemoryAgent["modelSelection"],
): ReadonlyMap<string, string | boolean> {
  const values = new Map<string, string | boolean>();
  for (const option of selection.options ?? []) {
    if (values.has(option.id)) continue;
    values.set(option.id, option.value);
  }
  return values;
}

function reasoningOptionOrder(driver: string): readonly string[] {
  const preferred =
    driver === "claudeAgent"
      ? ["effort", "thinking"]
      : driver === "codex"
        ? ["reasoningEffort"]
        : driver === "dsh"
          ? ["reasoning_effort"]
          : driver === "opencode"
            ? ["variant"]
            : driver === "pi" || driver === "omo" || driver === "omp"
              ? ["thinking"]
              : ["reasoningEffort"];
  return [...preferred, ...REASONING_OPTION_IDS.filter((id) => !preferred.includes(id))];
}

function normalizeLevel(value: string): string | undefined {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  return trimmed === "none" ? "off" : trimmed;
}

function explicitReasoningLevel(
  driver: string,
  options: ReadonlyMap<string, string | boolean>,
): string | undefined {
  for (const id of reasoningOptionOrder(driver)) {
    if (!options.has(id)) continue;
    const value = options.get(id);
    if (typeof value === "boolean") return value ? "low" : "off";
    if (typeof value !== "string") continue;
    const level = normalizeLevel(value);
    if (level !== undefined) return level;
  }
  return undefined;
}

function resolveReasoningLevel(
  resolved: ResolvedGeneration,
  options: ReadonlyMap<string, string | boolean>,
): string | undefined {
  if (resolved.model.supportsReasoning === false) return undefined;
  const explicit = explicitReasoningLevel(resolved.driver, options);
  if (explicit !== undefined) return explicit;
  if (typeof resolved.defaultReasoning === "string") {
    const fallback = normalizeLevel(resolved.defaultReasoning);
    if (fallback !== undefined) return fallback;
  }
  return resolved.model.supportsReasoning === true ? "low" : undefined;
}

function resolveServiceTier(
  options: ReadonlyMap<string, string | boolean>,
  protocol: ModelServiceProtocol,
): string | undefined {
  if (protocol === "gemini") return undefined;
  const raw = options.get("serviceTier");
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed && trimmed.toLowerCase() !== "default") return trimmed;
  }
  return options.get("fastMode") === true ? "fast" : undefined;
}

function outputBudget(model: ModelServiceModel, hasReasoning: boolean, hasTools: boolean): number {
  const cap = hasReasoning || hasTools ? MAX_REASONING_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS;
  const advertised = model.maxOutputTokens;
  if (typeof advertised === "number" && Number.isFinite(advertised) && advertised > 0)
    return Math.min(Math.max(1, Math.floor(advertised)), cap);
  return cap;
}

function validateCallId(value: unknown, protocol: ModelServiceProtocol): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_CALL_ID_LENGTH ||
    !isWellFormedString(value)
  )
    throw protocolError("upstream_error", protocol);
  return value;
}

function validateToolName(value: unknown, protocol: ModelServiceProtocol): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_TOOL_NAME_LENGTH ||
    !isWellFormedString(value)
  )
    throw protocolError("upstream_error", protocol);
  return value;
}

function toolArgumentsJson(value: unknown): string {
  if (value === undefined) return "{}";
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    failValidation();
  }
  if (serialized === undefined) failValidation();
  return serialized;
}

function toolArgumentsObject(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  const args = record(value);
  if (!args) failValidation();
  return args;
}

function reasoningParts(value: unknown, protocol: ModelServiceProtocol): readonly ReasoningPart[] {
  if (!Array.isArray(value)) throw protocolError("upstream_error", protocol);
  const parts: ReasoningPart[] = [];
  for (const raw of value) {
    const part = record(raw);
    const type = part?.type;
    if (!part || typeof type !== "string" || type.length === 0)
      throw protocolError("upstream_error", protocol);
    if (Object.keys(part).some((key) => key !== "type" && key !== "text"))
      throw protocolError("upstream_error", protocol);
    if (Object.hasOwn(part, "text")) {
      const text = part.text;
      if (typeof text !== "string" || !isWellFormedString(text))
        throw protocolError("upstream_error", protocol);
      parts.push({ type, text });
    } else parts.push({ type });
  }
  return parts;
}

function responsesReasoningItem(
  item: Record<string, unknown>,
  protocol: ModelServiceProtocol,
): ResponsesReplayItem {
  const built: {
    type: "reasoning";
    id?: string;
    summary?: readonly ReasoningPart[];
    content?: readonly ReasoningPart[];
    encrypted_content?: string;
  } = { type: "reasoning" };
  if (item.id !== undefined) {
    if (
      typeof item.id !== "string" ||
      item.id.length === 0 ||
      item.id.length > MAX_CALL_ID_LENGTH ||
      !isWellFormedString(item.id)
    )
      throw protocolError("upstream_error", protocol);
    built.id = item.id;
  }
  if (item.summary !== undefined) built.summary = reasoningParts(item.summary, protocol);
  if (item.content !== undefined) built.content = reasoningParts(item.content, protocol);
  if (item.encrypted_content !== undefined) {
    if (
      typeof item.encrypted_content !== "string" ||
      item.encrypted_content.length > MAX_RESPONSE_BYTES ||
      !isWellFormedString(item.encrypted_content)
    )
      throw protocolError("upstream_error", protocol);
    built.encrypted_content = item.encrypted_content;
  }
  return built;
}

function responsesReplay(round: AgentRound): readonly ResponsesReplayItem[] {
  const replay = replayFor(round);
  if (replay === undefined)
    return round.calls.map((call): ResponsesReplayItem => ({
      type: "function_call",
      call_id: call.id,
      name: call.name,
      arguments: toolArgumentsJson(call.arguments),
    }));
  if (replay.protocol !== "openai-responses") failValidation();
  return replay.data.items;
}

function geminiSignature(
  part: Record<string, unknown>,
  protocol: ModelServiceProtocol,
): string | undefined {
  const camel = part.thoughtSignature;
  const snake = part.thought_signature;
  if (camel !== undefined && snake !== undefined && camel !== snake)
    throw protocolError("upstream_error", protocol);
  const value = camel ?? snake;
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_RESPONSE_BYTES ||
    !isWellFormedString(value)
  )
    throw protocolError("upstream_error", protocol);
  return value;
}

function geminiReplay(round: AgentRound): {
  readonly parts: readonly GeminiReplayPart[];
  readonly responses: readonly unknown[];
} {
  const replay = replayFor(round);
  if (replay === undefined)
    return {
      parts: round.calls.map((call): GeminiReplayPart => ({
        functionCall: { name: call.name, args: toolArgumentsObject(call.arguments) },
      })),
      responses: round.calls.map((call, index) => ({
        functionResponse: { name: call.name, response: { result: round.results[index]! } },
      })),
    };
  if (replay.protocol !== "gemini") failValidation();
  const responses: unknown[] = [];
  let index = 0;
  for (const part of replay.data.parts) {
    if (!("functionCall" in part)) continue;
    const call = round.calls[index];
    if (call === undefined) failValidation();
    const functionResponse: Record<string, unknown> = {
      name: call.name,
      response: { result: round.results[index]! },
    };
    if (part.functionCall.id !== undefined) functionResponse.id = part.functionCall.id;
    responses.push({ functionResponse });
    index++;
  }
  if (index !== round.calls.length) failValidation();
  return { parts: replay.data.parts, responses };
}

function visibleText(
  parts: readonly string[],
  calls: readonly AgentCall[],
  protocol: ModelServiceProtocol,
): string {
  const text = parts.join("");
  if (text.trim().length === 0) {
    if (calls.length === 0) throw protocolError("empty_output", protocol);
    return "";
  }
  return text;
}

function parseToolArgumentsText(value: unknown, protocol: ModelServiceProtocol): unknown {
  if (typeof value !== "string") throw protocolError("upstream_error", protocol);
  if (value.trim().length === 0) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    throw protocolError("json_parse_error", protocol);
  }
}

function incompleteReason(value: unknown): "max_output_tokens" | "content_filter" | "other" {
  const details = record(value);
  const reason = details?.reason;
  return reason === "max_output_tokens" || reason === "content_filter" ? reason : "other";
}

function parseOpenAIResponses(body: unknown): AgentResponse {
  const protocol = "openai-responses";
  const result = record(body);
  if (!result || result.error) throw protocolError("upstream_error", protocol);
  const status = result.status;
  if (status === "failed" || status === "cancelled")
    throw protocolError("upstream_error", protocol);
  if (status === "incomplete")
    throw protocolError("incomplete_output", protocol, incompleteReason(result.incomplete_details));
  if (status !== undefined && status !== "completed")
    throw protocolError("upstream_error", protocol);
  const textParts: string[] = [];
  const calls: AgentCall[] = [];
  const replayItems: ResponsesReplayItem[] = [];
  if (result.output !== undefined) {
    if (!Array.isArray(result.output)) throw protocolError("upstream_error", protocol);
    for (const raw of result.output as readonly unknown[]) {
      const item = record(raw);
      if (!item) throw protocolError("upstream_error", protocol);
      if (item.type === "output_text") {
        if (typeof item.text !== "string") throw protocolError("upstream_error", protocol);
        textParts.push(item.text);
        continue;
      }
      if (item.type === "reasoning") {
        replayItems.push(responsesReasoningItem(item, protocol));
        continue;
      }
      if (item.type === "message") {
        if (!Array.isArray(item.content)) throw protocolError("upstream_error", protocol);
        for (const rawPart of item.content as readonly unknown[]) {
          const part = record(rawPart);
          if (
            part &&
            (part.type === "output_text" || part.type === "text") &&
            typeof part.text === "string"
          )
            textParts.push(part.text);
        }
        continue;
      }
      if (item.type === "function_call") {
        let itemId: string | undefined;
        if (item.id !== undefined) {
          if (
            typeof item.id !== "string" ||
            item.id.length === 0 ||
            item.id.length > MAX_CALL_ID_LENGTH ||
            !isWellFormedString(item.id)
          )
            throw protocolError("upstream_error", protocol);
          itemId = item.id;
        }
        const callId = validateCallId(item.call_id ?? itemId, protocol);
        const name = validateToolName(item.name, protocol);
        const argsText = item.arguments;
        if (typeof argsText !== "string") throw protocolError("upstream_error", protocol);
        const args = parseToolArgumentsText(argsText, protocol);
        calls.push({ id: callId, name, arguments: args });
        const replayItem: {
          type: "function_call";
          id?: string;
          call_id: string;
          name: string;
          arguments: string;
        } = {
          type: "function_call",
          call_id: callId,
          name,
          arguments: argsText,
        };
        if (itemId !== undefined) replayItem.id = itemId;
        replayItems.push(replayItem);
        continue;
      }
      throw protocolError("upstream_error", protocol);
    }
  } else if (typeof result.output_text !== "string") {
    throw protocolError("upstream_error", protocol);
  }
  if (textParts.length === 0 && typeof result.output_text === "string")
    textParts.push(result.output_text);
  const text = visibleText(textParts, calls, protocol);
  return {
    text,
    calls,
    ...(calls.length > 0 ? { replay: replayOf({ protocol, data: { items: replayItems } }) } : {}),
  };
}

function parseOpenAIChat(body: unknown): AgentResponse {
  const protocol = "openai-chat";
  const result = record(body);
  if (!result || result.error) throw protocolError("upstream_error", protocol);
  if (!Array.isArray(result.choices)) throw protocolError("upstream_error", protocol);
  if (result.choices.length === 0) throw protocolError("empty_output", protocol);
  const choice = record(result.choices[0]);
  if (!choice) throw protocolError("upstream_error", protocol);
  const finish = choice.finish_reason;
  if (finish === "length") throw protocolError("incomplete_output", protocol, "max_output_tokens");
  if (finish === "content_filter")
    throw protocolError("incomplete_output", protocol, "content_filter");
  if (
    finish !== undefined &&
    finish !== null &&
    finish !== "stop" &&
    finish !== "tool_calls" &&
    finish !== "function_call"
  )
    throw protocolError("upstream_error", protocol);
  const message = record(choice.message);
  let text = "";
  let contentText: string | null = null;
  const calls: AgentCall[] = [];
  let reasoning:
    | { readonly field: "reasoning_content" | "reasoning"; readonly text: string }
    | undefined;
  if (message) {
    const content = message.content;
    if (typeof content === "string") {
      text = content;
      contentText = content;
    } else if (content === null || content === undefined) {
      contentText = null;
    } else if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const rawPart of content as readonly unknown[]) {
        const part = record(rawPart);
        if (part && typeof part.text === "string") parts.push(part.text);
      }
      text = parts.join("");
      contentText = text.length === 0 ? null : text;
    } else {
      throw protocolError("upstream_error", protocol);
    }
    if (message.tool_calls !== undefined) {
      if (!Array.isArray(message.tool_calls)) throw protocolError("upstream_error", protocol);
      for (const rawCall of message.tool_calls as readonly unknown[]) {
        const call = record(rawCall);
        if (!call) throw protocolError("upstream_error", protocol);
        if (call.type !== undefined && call.type !== "function")
          throw protocolError("upstream_error", protocol);
        const id = validateCallId(call.id, protocol);
        const fn = record(call.function);
        if (!fn) throw protocolError("upstream_error", protocol);
        const name = validateToolName(fn.name, protocol);
        const args = parseToolArgumentsText(fn.arguments, protocol);
        calls.push({ id, name, arguments: args });
      }
    }
    if (typeof message.reasoning_content === "string") {
      reasoning = { field: "reasoning_content", text: message.reasoning_content };
    } else if (message.reasoning_content !== undefined && message.reasoning_content !== null) {
      throw protocolError("upstream_error", protocol);
    } else if (typeof message.reasoning === "string") {
      reasoning = { field: "reasoning", text: message.reasoning };
    }
  } else if (typeof choice.text === "string") {
    text = choice.text;
    contentText = choice.text;
  }
  const visible = visibleText(text.length > 0 ? [text] : [], calls, protocol);
  const replayData: {
    text: string | null;
    reasoning?: { field: "reasoning_content" | "reasoning"; text: string };
  } = { text: contentText };
  if (reasoning !== undefined) replayData.reasoning = reasoning;
  if (calls.length > 0) {
    if (
      contentText !== null &&
      (!isWellFormedString(contentText) || utf8Bytes(contentText) > MAX_RESPONSE_BYTES)
    )
      throw protocolError("upstream_error", protocol);
    if (
      reasoning !== undefined &&
      (!isWellFormedString(reasoning.text) || utf8Bytes(reasoning.text) > MAX_RESPONSE_BYTES)
    )
      throw protocolError("upstream_error", protocol);
  }
  return {
    text: visible,
    calls,
    ...(calls.length > 0 ? { replay: replayOf({ protocol, data: replayData }) } : {}),
  };
}

function anthropicInput(value: unknown, protocol: ModelServiceProtocol): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  const input = record(value);
  if (!input) throw protocolError("upstream_error", protocol);
  return input;
}

function parseAnthropic(body: unknown): AgentResponse {
  const protocol = "anthropic-messages";
  const result = record(body);
  if (!result || result.error) throw protocolError("upstream_error", protocol);
  if (result.type !== "message" || !Array.isArray(result.content))
    throw protocolError("upstream_error", protocol);
  const stop = result.stop_reason;
  if (stop === "max_tokens")
    throw protocolError("incomplete_output", protocol, "max_output_tokens");
  if (stop === "refusal") throw protocolError("incomplete_output", protocol, "content_filter");
  if (
    stop !== undefined &&
    stop !== null &&
    stop !== "end_turn" &&
    stop !== "tool_use" &&
    stop !== "stop_sequence"
  )
    throw protocolError("incomplete_output", protocol, "other");
  const textParts: string[] = [];
  const calls: AgentCall[] = [];
  const thinking: AnthropicThinking[] = [];
  for (const raw of result.content as readonly unknown[]) {
    const block = record(raw);
    if (!block) throw protocolError("upstream_error", protocol);
    if (block.type === "text") {
      if (typeof block.text !== "string") throw protocolError("upstream_error", protocol);
      textParts.push(block.text);
      continue;
    }
    if (block.type === "thinking") {
      if (
        typeof block.thinking !== "string" ||
        !isWellFormedString(block.thinking) ||
        typeof block.signature !== "string" ||
        block.signature.length === 0 ||
        block.signature.length > MAX_RESPONSE_BYTES ||
        !isWellFormedString(block.signature)
      )
        throw protocolError("upstream_error", protocol);
      thinking.push({
        type: "thinking",
        thinking: block.thinking,
        signature: block.signature,
      });
      continue;
    }
    if (block.type === "redacted_thinking") {
      if (
        typeof block.data !== "string" ||
        block.data.length === 0 ||
        block.data.length > MAX_RESPONSE_BYTES ||
        !isWellFormedString(block.data)
      )
        throw protocolError("upstream_error", protocol);
      thinking.push({ type: "redacted_thinking", data: block.data });
      continue;
    }
    if (block.type === "tool_use") {
      const id = validateCallId(block.id, protocol);
      const name = validateToolName(block.name, protocol);
      const input = anthropicInput(block.input, protocol);
      calls.push({ id, name, arguments: input });
      continue;
    }
    throw protocolError("upstream_error", protocol);
  }
  const text = visibleText(textParts, calls, protocol);
  if (calls.length > 0 && (!isWellFormedString(text) || utf8Bytes(text) > MAX_RESPONSE_BYTES))
    throw protocolError("upstream_error", protocol);
  return {
    text,
    calls,
    ...(calls.length > 0 ? { replay: replayOf({ protocol, data: { text, thinking } }) } : {}),
  };
}

function geminiArgs(value: unknown, protocol: ModelServiceProtocol): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  const args = record(value);
  if (!args) throw protocolError("upstream_error", protocol);
  return args;
}

function parseGemini(body: unknown): AgentResponse {
  const protocol = "gemini";
  const result = record(body);
  if (!result || result.error) throw protocolError("upstream_error", protocol);
  const promptFeedback = record(result.promptFeedback);
  const blocked =
    typeof promptFeedback?.blockReason === "string" && promptFeedback.blockReason.trim().length > 0;
  if (!Array.isArray(result.candidates)) {
    if (blocked) throw protocolError("incomplete_output", protocol, "content_filter");
    throw protocolError("upstream_error", protocol);
  }
  if (result.candidates.length === 0) {
    if (blocked) throw protocolError("incomplete_output", protocol, "content_filter");
    throw protocolError("empty_output", protocol);
  }
  const candidate = record(result.candidates[0]);
  if (!candidate) throw protocolError("upstream_error", protocol);
  const finish = candidate.finishReason;
  if (typeof finish === "string" && finish.length > 0) {
    const upper = finish.toUpperCase();
    if (upper === "MAX_TOKENS")
      throw protocolError("incomplete_output", protocol, "max_output_tokens");
    if (GEMINI_SAFETY_REASONS[upper] === true)
      throw protocolError("incomplete_output", protocol, "content_filter");
    if (upper === "MALFORMED_FUNCTION_CALL" || upper === "UNEXPECTED_TOOL_CALL")
      throw protocolError("upstream_error", protocol);
    if (upper !== "STOP") throw protocolError("incomplete_output", protocol, "other");
  } else if (finish !== undefined && finish !== null) {
    throw protocolError("upstream_error", protocol);
  }
  const content = record(candidate.content);
  if (!content || !Array.isArray(content.parts)) throw protocolError("upstream_error", protocol);
  if (content.parts.length === 0) throw protocolError("empty_output", protocol);
  const textParts: string[] = [];
  const calls: AgentCall[] = [];
  const replayParts: GeminiReplayPart[] = [];
  for (const raw of content.parts as readonly unknown[]) {
    const part = record(raw);
    if (!part) throw protocolError("upstream_error", protocol);
    const hasText = Object.hasOwn(part, "text");
    const hasFunctionCall = Object.hasOwn(part, "functionCall");
    if (hasText === hasFunctionCall) throw protocolError("upstream_error", protocol);
    const signature = geminiSignature(part, protocol);
    if (hasText) {
      if (typeof part.text !== "string" || !isWellFormedString(part.text))
        throw protocolError("upstream_error", protocol);
      if (part.thought !== undefined && typeof part.thought !== "boolean")
        throw protocolError("upstream_error", protocol);
      if (part.thought === true) {
        const built: { text: string; thought?: boolean; thoughtSignature?: string } = {
          text: part.text,
          thought: true,
        };
        if (signature !== undefined) built.thoughtSignature = signature;
        replayParts.push(built);
      } else {
        textParts.push(part.text);
        const built: { text: string; thoughtSignature?: string } = { text: part.text };
        if (signature !== undefined) built.thoughtSignature = signature;
        replayParts.push(built);
      }
      continue;
    }
    if (Object.hasOwn(part, "thought")) throw protocolError("upstream_error", protocol);
    const fn = record(part.functionCall);
    if (!fn) throw protocolError("upstream_error", protocol);
    const name = validateToolName(fn.name, protocol);
    const args = geminiArgs(fn.args, protocol);
    let providedId: string | undefined;
    if (fn.id !== undefined) providedId = validateCallId(fn.id, protocol);
    const callId = providedId ?? `call_${calls.length}`;
    calls.push({ id: callId, name, arguments: args });
    const fnPayload: { name: string; args: Record<string, unknown>; id?: string } = {
      name,
      args,
    };
    if (providedId !== undefined) fnPayload.id = providedId;
    const built: {
      functionCall: { name: string; args: Record<string, unknown>; id?: string };
      thoughtSignature?: string;
    } = { functionCall: fnPayload };
    if (signature !== undefined) built.thoughtSignature = signature;
    replayParts.push(built);
  }
  const text = visibleText(textParts, calls, protocol);
  return {
    text,
    calls,
    ...(calls.length > 0 ? { replay: replayOf({ protocol, data: { parts: replayParts } }) } : {}),
  };
}

function openAiReasoningEffort(level: string): string {
  if (level === "off") return "none";
  if (level === "ultra") return "max";
  return level;
}

function geminiThinkingLevel(level: string): string {
  if (level === "minimal") return "MINIMAL";
  if (level === "low") return "LOW";
  if (level === "medium") return "MEDIUM";
  if (level === "high") return "HIGH";
  if (level === "xhigh" || level === "max" || level === "ultra") return "HIGH";
  return level.toUpperCase();
}

function prepareRequest(resolved: ResolvedGeneration, request: AgentRequest): Prepared {
  const prompt = request.prompt;
  if (typeof prompt !== "string" || !isWellFormedString(prompt)) failValidation();
  if (
    includesSecret(prompt, resolved.secrets) ||
    includesSecret(resolved.model.id, resolved.secrets)
  )
    failValidation();
  const tools = request.tools !== undefined && request.tools.length > 0 ? request.tools : undefined;
  const history = request.history;
  if (tools === undefined && history !== undefined && history.length > 0) failValidation();
  const rounds: readonly AgentRound[] = tools === undefined ? [] : (history ?? []);
  const options = optionValues(resolved.agent.modelSelection);
  const reasoningLevel = resolveReasoningLevel(resolved, options);
  const serviceTier = resolveServiceTier(options, resolved.protocol);
  const maxTokens = outputBudget(resolved.model, reasoningLevel !== undefined, tools !== undefined);
  const capture = tools === undefined;
  switch (resolved.protocol) {
    case "openai-responses": {
      let responsesInput: unknown = prompt;
      if (rounds.length > 0) {
        const items: unknown[] = [{ role: "user", content: prompt }];
        for (const round of rounds) {
          for (const item of responsesReplay(round)) items.push(item);
          for (const [index, call] of round.calls.entries())
            items.push({
              type: "function_call_output",
              call_id: call.id,
              output: round.results[index]!,
            });
        }
        responsesInput = items;
      }
      return {
        protocol: resolved.protocol,
        capture,
        tools,
        reasoningLevel,
        serviceTier,
        maxTokens,
        responsesInput,
      };
    }
    case "openai-chat": {
      const messages: unknown[] = [{ role: "user", content: prompt }];
      for (const round of rounds) {
        const replay = replayFor(round);
        const assistant: Record<string, unknown> = {
          role: "assistant",
          content: null,
          tool_calls: round.calls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: toolArgumentsJson(call.arguments) },
          })),
        };
        if (replay !== undefined) {
          if (replay.protocol !== "openai-chat") failValidation();
          assistant.content = replay.data.text;
          if (replay.data.reasoning !== undefined)
            assistant[replay.data.reasoning.field] = replay.data.reasoning.text;
        }
        messages.push(assistant);
        for (const [index, call] of round.calls.entries())
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: round.results[index]!,
          });
      }
      return {
        protocol: resolved.protocol,
        capture,
        tools,
        reasoningLevel,
        serviceTier,
        maxTokens,
        chatMessages: messages,
      };
    }
    case "anthropic-messages": {
      const messages: unknown[] = [{ role: "user", content: prompt }];
      for (const round of rounds) {
        const replay = replayFor(round);
        const content: unknown[] = [];
        if (replay !== undefined) {
          if (replay.protocol !== "anthropic-messages") failValidation();
          for (const block of replay.data.thinking) content.push(block);
          if (replay.data.text.length > 0) content.push({ type: "text", text: replay.data.text });
        }
        for (const call of round.calls)
          content.push({
            type: "tool_use",
            id: call.id,
            name: call.name,
            input: toolArgumentsObject(call.arguments),
          });
        messages.push({ role: "assistant", content });
        messages.push({
          role: "user",
          content: round.calls.map((call, index) => ({
            type: "tool_result",
            tool_use_id: call.id,
            content: round.results[index]!,
          })),
        });
      }
      return {
        protocol: resolved.protocol,
        capture,
        tools,
        reasoningLevel,
        serviceTier,
        maxTokens,
        anthropicMessages: messages,
      };
    }
    case "gemini": {
      const contents: unknown[] = [{ role: "user", parts: [{ text: prompt }] }];
      for (const round of rounds) {
        const turn = geminiReplay(round);
        contents.push({ role: "model", parts: turn.parts });
        contents.push({ role: "user", parts: turn.responses });
      }
      return {
        protocol: resolved.protocol,
        capture,
        tools,
        reasoningLevel,
        serviceTier,
        maxTokens,
        geminiContents: contents,
      };
    }
  }
}

function buildBody(
  resolved: ResolvedGeneration,
  prepared: Prepared,
  omitted: ReadonlySet<OptionalField>,
): Record<string, unknown> {
  const model = resolved.agent.modelId;
  switch (prepared.protocol) {
    case "openai-responses": {
      const body: Record<string, unknown> = {
        model,
        input: prepared.responsesInput,
        max_output_tokens: prepared.maxTokens,
        stream: false,
        store: false,
      };
      if (!omitted.has("reasoning") && prepared.reasoningLevel !== undefined)
        body.reasoning = { effort: openAiReasoningEffort(prepared.reasoningLevel) };
      if (prepared.capture && !omitted.has("text")) body.text = { format: { type: "json_object" } };
      if (prepared.tools !== undefined)
        body.tools = prepared.tools.map((tool) => ({
          type: "function",
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        }));
      if (prepared.serviceTier !== undefined) body.service_tier = prepared.serviceTier;
      return body;
    }
    case "openai-chat": {
      const slug = model.split("/").at(-1) ?? "";
      const budgetField = CHAT_COMPLETION_BUDGET_MODEL.test(slug)
        ? "max_completion_tokens"
        : "max_tokens";
      const body: Record<string, unknown> = {
        model,
        messages: prepared.chatMessages,
        stream: false,
        [budgetField]: prepared.maxTokens,
      };
      if (!omitted.has("reasoning") && prepared.reasoningLevel !== undefined)
        body.reasoning_effort = openAiReasoningEffort(prepared.reasoningLevel);
      if (prepared.tools !== undefined)
        body.tools = prepared.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        }));
      if (prepared.serviceTier !== undefined) body.service_tier = prepared.serviceTier;
      return body;
    }
    case "anthropic-messages": {
      const body: Record<string, unknown> = {
        model,
        messages: prepared.anthropicMessages,
        max_tokens: prepared.maxTokens,
        stream: false,
      };
      if (
        !omitted.has("reasoning") &&
        prepared.reasoningLevel !== undefined &&
        prepared.reasoningLevel !== "off"
      )
        body.output_config = { effort: prepared.reasoningLevel };
      if (prepared.tools !== undefined)
        body.tools = prepared.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        }));
      if (prepared.serviceTier !== undefined) body.service_tier = prepared.serviceTier;
      return body;
    }
    case "gemini": {
      const generationConfig: Record<string, unknown> = {
        maxOutputTokens: prepared.maxTokens,
      };
      if (!omitted.has("reasoning") && prepared.reasoningLevel !== undefined) {
        generationConfig.thinkingConfig =
          prepared.reasoningLevel === "off"
            ? { thinkingBudget: 0 }
            : { thinkingLevel: geminiThinkingLevel(prepared.reasoningLevel) };
      }
      const body: Record<string, unknown> = {
        contents: prepared.geminiContents,
        generationConfig,
      };
      if (prepared.tools !== undefined)
        body.tools = [
          {
            functionDeclarations: prepared.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            })),
          },
        ];
      return body;
    }
  }
}

function mapGatewayError(
  error: ModelServiceError,
  protocol: ModelServiceProtocol,
): AgentGenerationError {
  if (error.status === 503) return new AgentGenerationError("model_unavailable", { protocol });
  if (error.status === 502) return new AgentGenerationError("request_failed", { protocol });
  if (error.status !== undefined)
    return new AgentGenerationError("http_status", { httpStatus: error.status, protocol });
  return new AgentGenerationError("request_failed", { protocol });
}

function classifyError(error: unknown, protocol: ModelServiceProtocol): AgentGenerationError {
  if (error instanceof AgentGenerationError) return error;
  if (isModelServiceError(error)) return mapGatewayError(error, protocol);
  return new AgentGenerationError("request_failed", { protocol });
}

function parseReply(
  resolved: ResolvedGeneration,
  prepared: Prepared,
  reply: GatewayReply,
): AgentResponse {
  const protocol = resolved.protocol;
  if (reply.code === "response_limit") throw protocolError("response_limit", protocol);
  if (reply.status < 200 || reply.status >= 300)
    throw new AgentGenerationError("http_status", { httpStatus: reply.status, protocol });
  if (reply.code !== undefined) throw protocolError("upstream_error", protocol);
  if (!prepared.capture && resolved.secrets.length > 0 && reply.body !== undefined) {
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(reply.body);
    } catch {
      serialized = undefined;
    }
    if (serialized !== undefined && includesSecret(serialized, resolved.secrets))
      throw new AgentGenerationError("validation_rejected", { protocol });
  }
  switch (protocol) {
    case "openai-responses":
      return parseOpenAIResponses(reply.body);
    case "openai-chat":
      return parseOpenAIChat(reply.body);
    case "anthropic-messages":
      return parseAnthropic(reply.body);
    case "gemini":
      return parseGemini(reply.body);
  }
}

export function makeAgentGenerate(
  agent: MemoryAgent,
  settings: ServerSettings,
  generate: GatewayGenerate,
  projectId?: ProjectId,
): AgentGenerate {
  const resolved = resolveGeneration(agent, settings, projectId);
  return async (request) => {
    const prepared = prepareRequest(resolved, request);
    const timeout = prepared.capture ? CAPTURE_TIMEOUT : MAINTENANCE_TIMEOUT;
    try {
      const program = Effect.gen(function* () {
        let omitted: ReadonlySet<OptionalField> = new Set();
        let retried = false;
        while (true) {
          const body = buildBody(resolved, prepared, omitted);
          const reply = yield* generate({
            selection: agent.modelSelection,
            serviceId: agent.serviceId,
            modelId: agent.modelId,
            serviceRevision: agent.serviceRevision,
            protocol: resolved.protocol,
            body,
            ...(projectId === undefined ? {} : { projectId }),
          }).pipe(Effect.mapError((error) => mapGatewayError(error, resolved.protocol)));
          if (
            !retried &&
            (reply.status === 400 || reply.status === 422) &&
            reply.unsupported !== undefined &&
            reply.unsupported.length > 0
          ) {
            const fields = new Set<OptionalField>();
            for (const field of reply.unsupported) {
              if ((field === "text" || field === "reasoning") && Object.hasOwn(body, field))
                fields.add(field);
            }
            if (fields.size > 0) {
              retried = true;
              omitted = new Set([...omitted, ...fields]);
              continue;
            }
          }
          return reply;
        }
      }).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(new AgentGenerationError("timeout", { protocol: resolved.protocol })),
        }),
      );
      const reply = await Effect.runPromise(program);
      return parseReply(resolved, prepared, reply);
    } catch (error) {
      throw classifyError(error, resolved.protocol);
    }
  };
}
