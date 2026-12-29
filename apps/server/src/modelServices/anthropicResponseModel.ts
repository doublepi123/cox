import type { ModelServiceProtocol } from "@t3tools/contracts";
import { makeModelServiceSseParser } from "./sse.ts";

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function withAnthropicResponseModel(value: unknown, model: string): unknown {
  const message = object(value);
  return message?.type === "message" && typeof message.model === "string"
    ? { ...message, model }
    : value;
}

export function withResponseModel(value: unknown, model: string, protocol: ModelServiceProtocol) {
  const event = object(value);
  if (!event) return value;
  if (protocol === "anthropic-messages") {
    if (event.type !== "message_start") return withAnthropicResponseModel(event, model);
    const message = withAnthropicResponseModel(event.message, model);
    return message === event.message ? value : { ...event, message };
  }
  const response = object(event.response);
  if (protocol === "openai-responses" && typeof response?.model === "string")
    return { ...event, response: { ...response, model } };
  const field = protocol === "gemini" ? "modelVersion" : "model";
  return typeof event[field] === "string" ? { ...event, [field]: model } : value;
}

export function makeModelServiceResponseStream(
  protocol: ModelServiceProtocol,
  model: string | undefined,
) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const encoder = new TextEncoder();
  const frames = makeModelServiceSseParser("frame");
  const rewrite = (frame: string): string => {
    if (model === undefined) return frame;
    const newline = frame.endsWith("\r\n\r\n") ? "\r\n" : "\n";
    const lines = frame.split(/\r?\n/u);
    const data = lines.filter((line) => line.startsWith("data:"));
    if (!data.length) return frame;
    let event: Record<string, unknown> | undefined;
    try {
      event = object(JSON.parse(data.map((line) => line.slice(5).replace(/^ /u, "")).join("\n")));
    } catch {
      return frame;
    }
    const rewritten = withResponseModel(event, model, protocol);
    if (rewritten === event) return frame;
    let wroteData = false;
    return lines
      .flatMap((line) => {
        if (!line.startsWith("data:")) return [line];
        if (wroteData) return [];
        wroteData = true;
        return [`data: ${JSON.stringify(rewritten)}`];
      })
      .join(newline);
  };
  return {
    push: (chunk: Uint8Array) =>
      encoder.encode(
        frames(decoder.decode(chunk, { stream: true }))
          .map(rewrite)
          .join(""),
      ),
    finish: () => {
      frames(decoder.decode());
      frames.finish();
    },
  };
}
