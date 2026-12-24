import type { ModelServiceProtocol } from "@t3tools/contracts";

export type AgentFailureCode =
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
  | "source_changed"
  | "agent_unavailable"
  | "tool_denied"
  | "tool_limit"
  | "proposal_required";

export type AgentFailureDetails = {
  readonly httpStatus?: number;
  readonly reason?: "max_output_tokens" | "content_filter" | "other";
  readonly protocol?: ModelServiceProtocol;
};

export class AgentGenerationError extends Error {
  readonly code: AgentFailureCode;
  readonly details: AgentFailureDetails;

  constructor(code: AgentFailureCode = "request_failed", details: AgentFailureDetails = {}) {
    super("Agent generation failed.");
    this.name = "AgentGenerationError";
    this.code = code;
    this.details = details;
  }
}
