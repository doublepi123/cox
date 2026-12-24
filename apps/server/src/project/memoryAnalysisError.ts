import { ModelServiceError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  AgentGenerationError,
  type AgentFailureCode,
  type AgentFailureDetails,
} from "../modelServices/agentGenerationError.ts";

export type CaptureWarning = {
  readonly code: "validation_rejected";
  readonly rejected: number;
};

const isModelServiceError = Schema.is(ModelServiceError);

export class MemoryAnalysisError extends Error {
  readonly code: AgentFailureCode;
  readonly details: AgentFailureDetails;

  constructor(code: AgentFailureCode = "request_failed", details: AgentFailureDetails = {}) {
    super("Memory analysis failed.");
    this.name = "MemoryAnalysisError";
    this.code = code;
    this.details = details;
  }
}

function sanitizeFailureDetails(details: AgentFailureDetails): AgentFailureDetails {
  return {
    ...(details.httpStatus !== undefined ? { httpStatus: details.httpStatus } : {}),
    ...(details.reason !== undefined ? { reason: details.reason } : {}),
    ...(details.protocol !== undefined ? { protocol: details.protocol } : {}),
  };
}

function mapModelServiceError(error: ModelServiceError): MemoryAnalysisError {
  if (error.status === 503) return new MemoryAnalysisError("model_unavailable");
  if (error.status === 502) return new MemoryAnalysisError("request_failed");
  if (error.status !== undefined)
    return new MemoryAnalysisError("http_status", { httpStatus: error.status });
  return new MemoryAnalysisError("request_failed");
}

export function asMemoryFailure(error: unknown): MemoryAnalysisError {
  if (error instanceof MemoryAnalysisError) return error;
  if (error instanceof AgentGenerationError)
    return new MemoryAnalysisError(error.code, sanitizeFailureDetails(error.details));
  if (isModelServiceError(error)) return mapModelServiceError(error);
  return new MemoryAnalysisError("request_failed");
}

export function memoryCaptureFailureMessage(error: unknown): string {
  return memoryFailureMessage("capture", error);
}

export function memoryFailureMessage(operation: "capture" | "maintenance", error: unknown): string {
  const { code, details } = asMemoryFailure(error);
  const message = `Memory ${operation} failed: ${code}`;
  if (code === "http_status" && details.httpStatus !== undefined)
    return `${message} (HTTP ${details.httpStatus})`;
  if (code === "incomplete_output" && details.reason && details.reason !== "other")
    return `${message} (${details.reason})`;
  return message;
}
