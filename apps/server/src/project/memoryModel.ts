import type {
  ModelServiceId,
  ModelServiceModel,
  ModelServiceProtocol,
  ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Stream from "effect/Stream";
import { modelServiceEndpoint, modelServiceHeaders } from "../modelServices/discovery.ts";
import { MemoryAnalysisError } from "./memoryAnalysisError.ts";

const MODEL_TIMEOUT = "20 seconds";
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_OUTPUT_TOKENS = 2_048;
const MAX_CAPTURE_OUTPUT_TOKENS = 8_192;

type ModelPurpose = "capture" | "maintenance";
type OptionalField = "text" | "reasoning";

type ModelRequest = {
  readonly url: URL;
  readonly body: Record<string, unknown>;
};

function includesSecret(value: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => value.includes(secret));
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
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
  throw new MemoryAnalysisError("model_unavailable", { protocol });
}

function buildModelRequest(
  service: Pick<ServerSettings["modelServices"][ModelServiceId], "baseUrl">,
  protocol: ModelServiceProtocol,
  model: ModelServiceModel,
  prompt: string,
  purpose: ModelPurpose,
  omitted: ReadonlySet<OptionalField> = new Set(),
): ModelRequest {
  const captureResponses = protocol === "openai-responses" && purpose === "capture";
  const reasoningCapture = captureResponses && model.supportsReasoning === true;
  const cap = reasoningCapture ? MAX_CAPTURE_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS;
  const maxTokens = Math.min(Math.max(1, Math.floor(model.maxOutputTokens ?? cap)), cap);
  switch (protocol) {
    case "openai-responses": {
      const body: Record<string, unknown> = {
        model: model.id,
        input: prompt,
        max_output_tokens: maxTokens,
        stream: false,
        store: false,
      };
      if (captureResponses) {
        if (!omitted.has("text")) body.text = { format: { type: "json_object" } };
        if (model.supportsReasoning === true && !omitted.has("reasoning"))
          body.reasoning = { effort: "low" };
      }
      return { url: modelServiceEndpoint(service, protocol, "responses"), body };
    }
    case "openai-chat":
      return {
        url: modelServiceEndpoint(service, protocol, "chat/completions"),
        body: {
          model: model.id,
          messages: [{ role: "user", content: prompt }],
          ...(/^(?:gpt-[5-9]|o[0-9])(?:[.-]|$)/i.test(model.id.split("/").at(-1) ?? "")
            ? { max_completion_tokens: maxTokens }
            : { max_tokens: maxTokens }),
          stream: false,
        },
      };
    case "anthropic-messages":
      return {
        url: modelServiceEndpoint(service, protocol, "messages"),
        body: {
          model: model.id,
          messages: [{ role: "user", content: prompt }],
          max_tokens: maxTokens,
          stream: false,
        },
      };
    case "gemini":
      return {
        url: modelServiceEndpoint(
          service,
          protocol,
          `models/${encodeURIComponent(model.id.replace(/^models\//, ""))}:generateContent`,
        ),
        body: {
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: maxTokens },
        },
      };
  }
}

function optionalFieldsIn(body: unknown): readonly OptionalField[] {
  const request = record(body);
  if (!request) return [];
  const fields: OptionalField[] = [];
  if (Object.hasOwn(request, "text")) fields.push("text");
  if (Object.hasOwn(request, "reasoning")) fields.push("reasoning");
  return fields;
}

function providerErrorDiagnostics(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
  if (typeof parsed === "string") return parsed;
  const body = record(parsed);
  if (!body) return "";
  const pieces: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value === "string" && value.trim().length > 0) pieces.push(value);
  };
  const error = record(body.error);
  if (error) {
    add(error.message);
    add(error.param);
    add(error.code);
  }
  add(body.error);
  add(body.message);
  add(body.param);
  add(body.code);
  return pieces.join(" ");
}

const UNSUPPORTED_OPTIONAL_SIGNAL = String.raw`(?:unsupported|unrecognized|unrecognised|not\s+supported|do(?:es)?\s+not\s+support|don['’]t\s+support|doesn['’]t\s+support|not\s+recognized|not\s+recognised|not\s+permitted|not\s+allowed|unknown\s+(?:parameter|field|argument|property|option|key|input)|unexpected\s+(?:parameter|field|argument|property|option|key|input))`;

const TEXT_FORMAT_REJECTION = new RegExp(
  `\\b${UNSUPPORTED_OPTIONAL_SIGNAL}\\b(?!\\s+models?\\b)[^.]{0,80}\\btext\\s*format\\b|\\btext\\s*format\\b[^.]{0,80}\\b${UNSUPPORTED_OPTIONAL_SIGNAL}\\b`,
  "i",
);
const REASONING_REJECTION = new RegExp(
  `\\b${UNSUPPORTED_OPTIONAL_SIGNAL}\\b(?!\\s+models?\\b)[^.]{0,80}\\breasoning(?!\\s+models?\\b)\\b|\\breasoning(?!\\s+models?\\b)\\b[^.]{0,80}\\b${UNSUPPORTED_OPTIONAL_SIGNAL}\\b`,
  "i",
);

function unsupportedOptionalFields(
  responseText: string,
  sent: readonly OptionalField[],
): readonly OptionalField[] {
  if (sent.length === 0) return [];
  const normalized = providerErrorDiagnostics(responseText)
    .toLowerCase()
    .replace(/[_/.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return [];
  const identified: OptionalField[] = [];
  if (sent.includes("text") && TEXT_FORMAT_REJECTION.test(normalized)) identified.push("text");
  if (sent.includes("reasoning") && REASONING_REJECTION.test(normalized))
    identified.push("reasoning");
  return identified;
}

const readResponseText = Effect.fn("readResponseText")(function* (
  stream: Stream.Stream<Uint8Array, HttpClientError.HttpClientError>,
  protocol: ModelServiceProtocol,
) {
  const decoder = new TextDecoder("utf-8");
  const chunks: string[] = [];
  let totalBytes = 0;
  yield* stream.pipe(
    Stream.runForEach((chunk) =>
      Effect.suspend(() => {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES)
          return Effect.fail(new MemoryAnalysisError("response_limit", { protocol }));
        const text = decoder.decode(chunk, { stream: true });
        if (text) chunks.push(text);
        return Effect.void;
      }),
    ),
  );
  const tail = decoder.decode();
  if (tail) chunks.push(tail);
  return chunks.join("");
});

function performRequest(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  protocol: ModelServiceProtocol,
  inspectErrorBody: boolean,
) {
  return Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const outgoing = yield* HttpClientRequest.bodyJson(
      HttpClientRequest.post(url).pipe(HttpClientRequest.setHeaders(headers)),
      body,
    );
    const response = yield* HttpClient.withScope(http)
      .execute(outgoing)
      .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
    if (
      (response.status < 200 || response.status >= 300) &&
      !(inspectErrorBody && (response.status === 400 || response.status === 422))
    )
      return { status: response.status, text: "" };
    const text = yield* readResponseText(response.stream, protocol);
    return { status: response.status, text };
  }).pipe(
    Effect.mapError((error) =>
      error instanceof MemoryAnalysisError
        ? error
        : new MemoryAnalysisError("request_failed", { protocol }),
    ),
  );
}

function visibleText(text: string, protocol: ModelServiceProtocol): string {
  if (text.trim().length === 0) throw new MemoryAnalysisError("empty_output", { protocol });
  return text;
}

function incompleteOutputReason(value: unknown): "max_output_tokens" | "content_filter" | "other" {
  const details = record(value);
  const reason = details?.reason;
  return reason === "max_output_tokens" || reason === "content_filter" ? reason : "other";
}

function responseTextForProtocol(protocol: ModelServiceProtocol, text: string): string {
  if (text.trim().length === 0) throw new MemoryAnalysisError("empty_output", { protocol });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MemoryAnalysisError("upstream_error", { protocol });
  }
  const body = record(parsed);
  if (!body || body.error) throw new MemoryAnalysisError("upstream_error", { protocol });
  switch (protocol) {
    case "openai-responses": {
      if (body.status === "failed" || body.status === "cancelled")
        throw new MemoryAnalysisError("upstream_error", { protocol });
      if (body.status === "incomplete")
        throw new MemoryAnalysisError("incomplete_output", {
          reason: incompleteOutputReason(body.incomplete_details),
          protocol,
        });
      const parts: string[] = [];
      if (body.output !== undefined) {
        if (!Array.isArray(body.output))
          throw new MemoryAnalysisError("upstream_error", { protocol });
        for (const item of body.output) {
          const itemRecord = record(item);
          if (!itemRecord) continue;
          if (itemRecord.type === "output_text" && typeof itemRecord.text === "string") {
            parts.push(itemRecord.text);
            continue;
          }
          if (itemRecord.type !== "message" || !Array.isArray(itemRecord.content)) continue;
          for (const part of itemRecord.content) {
            const partRecord = record(part);
            if (
              partRecord &&
              (partRecord.type === "output_text" || partRecord.type === "text") &&
              typeof partRecord.text === "string"
            )
              parts.push(partRecord.text);
          }
        }
      } else if (typeof body.output_text !== "string") {
        throw new MemoryAnalysisError("upstream_error", { protocol });
      }
      if (parts.length === 0 && typeof body.output_text === "string") parts.push(body.output_text);
      return visibleText(parts.join(""), protocol);
    }
    case "openai-chat": {
      if (!Array.isArray(body.choices))
        throw new MemoryAnalysisError("upstream_error", { protocol });
      if (body.choices.length === 0) throw new MemoryAnalysisError("empty_output", { protocol });
      const choice = record(body.choices[0]);
      if (!choice) throw new MemoryAnalysisError("upstream_error", { protocol });
      const message = record(choice.message);
      if (message) {
        if (typeof message.content === "string") return visibleText(message.content, protocol);
        if (Array.isArray(message.content)) {
          const parts = message.content.flatMap((part) => {
            const partRecord = record(part);
            return partRecord && typeof partRecord.text === "string" ? [partRecord.text] : [];
          });
          return visibleText(parts.join(""), protocol);
        }
      }
      if (typeof choice.text === "string") return visibleText(choice.text, protocol);
      throw new MemoryAnalysisError("empty_output", { protocol });
    }
    case "anthropic-messages": {
      if (body.type !== "message" || !Array.isArray(body.content))
        throw new MemoryAnalysisError("upstream_error", { protocol });
      const parts = body.content.flatMap((block) => {
        const blockRecord = record(block);
        return blockRecord && blockRecord.type === "text" && typeof blockRecord.text === "string"
          ? [blockRecord.text]
          : [];
      });
      return visibleText(parts.join(""), protocol);
    }
    case "gemini": {
      if (!Array.isArray(body.candidates))
        throw new MemoryAnalysisError("upstream_error", { protocol });
      if (body.candidates.length === 0) throw new MemoryAnalysisError("empty_output", { protocol });
      const candidate = record(body.candidates[0]);
      if (!candidate) throw new MemoryAnalysisError("upstream_error", { protocol });
      const content = record(candidate.content);
      if (!content || !Array.isArray(content.parts))
        throw new MemoryAnalysisError("upstream_error", { protocol });
      const parts = content.parts.flatMap((part) => {
        const partRecord = record(part);
        return partRecord && partRecord.thought !== true && typeof partRecord.text === "string"
          ? [partRecord.text]
          : [];
      });
      return visibleText(parts.join(""), protocol);
    }
  }
}

function sendWithCompatibility(
  initialRequest: ModelRequest,
  service: ServerSettings["modelServices"][ModelServiceId],
  protocol: ModelServiceProtocol,
  model: ModelServiceModel,
  prompt: string,
  purpose: ModelPurpose,
) {
  return Effect.gen(function* () {
    let omitted: ReadonlySet<OptionalField> = new Set();
    let request = initialRequest;
    let retried = false;
    while (true) {
      const sent = optionalFieldsIn(request.body);
      const response = yield* performRequest(
        request.url.href,
        modelServiceHeaders(service, protocol),
        request.body,
        protocol,
        sent.length > 0,
      );
      if (response.status >= 200 && response.status < 300) return response;
      if (!retried && (response.status === 400 || response.status === 422) && sent.length > 0) {
        const identified = unsupportedOptionalFields(response.text, sent);
        if (identified.length > 0) {
          retried = true;
          omitted = new Set([...omitted, ...identified]);
          request = buildModelRequest(service, protocol, model, prompt, purpose, omitted);
          continue;
        }
      }
      return response;
    }
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: MODEL_TIMEOUT,
      orElse: () => Effect.fail(new MemoryAnalysisError("timeout", { protocol })),
    }),
    Effect.provide(FetchHttpClient.layer),
  );
}

export async function requestModelText(
  service: ServerSettings["modelServices"][ModelServiceId],
  protocol: ModelServiceProtocol,
  model: ModelServiceModel,
  prompt: string,
  secrets: readonly string[],
  purpose: ModelPurpose,
): Promise<string> {
  try {
    const initial = buildModelRequest(service, protocol, model, prompt, purpose);
    assertAllowedModelUrl(initial.url, protocol);
    if (includesSecret(prompt, secrets) || includesSecret(model.id, secrets))
      throw new MemoryAnalysisError("validation_rejected", { protocol });
    const response = await Effect.runPromise(
      sendWithCompatibility(initial, service, protocol, model, prompt, purpose),
    );
    if (response.status < 200 || response.status >= 300)
      throw new MemoryAnalysisError("http_status", {
        httpStatus: response.status,
        protocol,
      });
    const modelText = responseTextForProtocol(protocol, response.text);
    if (
      purpose === "maintenance" &&
      (includesSecret(response.text, secrets) || includesSecret(modelText, secrets))
    )
      throw new MemoryAnalysisError("validation_rejected", { protocol });
    return modelText;
  } catch (error) {
    if (error instanceof MemoryAnalysisError) throw error;
    throw new MemoryAnalysisError("request_failed", { protocol });
  }
}
