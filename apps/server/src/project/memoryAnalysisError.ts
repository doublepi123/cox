import type { ModelServiceProtocol } from "@t3tools/contracts";

export type MemoryFailureCode =
  | "http_status"
  | "incomplete_output"
  | "empty_output"
  | "json_parse_error"
  | "validation_rejected"
  | "timeout"
  | "request_failed"
  | "model_unavailable"
  | "input_limit"
  | "response_limit"
  | "upstream_error"
  | "source_changed";

export type CaptureWarning = {
  readonly code: "validation_rejected";
  readonly rejected: number;
};

type MemoryFailureDetails = {
  readonly httpStatus?: number;
  readonly reason?: "max_output_tokens" | "content_filter" | "other";
  readonly protocol?: ModelServiceProtocol;
};

export class MemoryAnalysisError extends Error {
  readonly code: MemoryFailureCode;
  readonly details: MemoryFailureDetails;

  constructor(code: MemoryFailureCode = "request_failed", details: MemoryFailureDetails = {}) {
    super("Memory analysis failed.");
    this.name = "MemoryAnalysisError";
    this.code = code;
    this.details = details;
  }
}

export function memoryCaptureFailureMessage(error: unknown): string {
  const { code, details } =
    error instanceof MemoryAnalysisError ? error : new MemoryAnalysisError();
  const message = `Memory capture failed: ${code}`;
  if (code === "http_status" && details.httpStatus !== undefined)
    return `${message} (HTTP ${details.httpStatus})`;
  if (code === "incomplete_output" && details.reason && details.reason !== "other")
    return `${message} (${details.reason})`;
  return message;
}
