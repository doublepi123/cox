const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const codes = new Set([
  "invalid_encrypted_content",
  "unsupported_protocol",
  "endpoint_not_supported",
  "unsupported_parameter",
  "unsupported_value",
  "invalid_request_error",
  "incompatible_tool_choice_thinking",
  "invalid_parameter",
  "context_length_exceeded",
  "no_available_channel",
  "no_available_channels",
  "channel_unavailable",
  "upstream_timeout",
  "overloaded_error",
  "server_error",
  "rate_limit_error",
  "insufficient_quota",
  "insufficient_user_quota",
  "billing_hard_limit_reached",
  "invalid_api_key",
  "authentication_error",
  "permission_error",
  "model_not_found",
  "max_output_tokens",
  "content_filter",
  "invalid_prompt",
  "content_policy_violation",
  "cyber_policy",
  "safety_violation",
  "string_above_max_length",
]);

const overflowMessages = [
  /^prompt is too long(?::\s*(\d+) tokens\s*>\s*(\d+)(?: maximum)?)?/i,
  /^the input token count(?: \((\d+)\))? exceeds the maximum number of tokens allowed(?: \((\d+)\))?/i,
  /^this model's maximum context length is (\d+) tokens\. however, your messages resulted in (\d+) tokens/i,
  /^(?:request|input|prompt)? ?(?:has|contains)? ?too many tokens/i,
  /^[^.]{0,80}exceeds the context window/i,
];

export function upstreamContextOverflow(error: Readonly<Record<string, unknown>>):
  | {
      readonly description: string;
      readonly tokens?: number;
      readonly limit?: number;
    }
  | undefined {
  const coded = [error.code, error.type, error.reason].some(
    (value) => value === "context_length_exceeded" || value === "string_above_max_length",
  );
  const message =
    typeof error.message === "string" && error.message.length <= 16384 ? error.message.trim() : "";
  const index = overflowMessages.findIndex((pattern) => pattern.test(message));
  if (!coded && index < 0) return undefined;
  const match = index < 0 ? null : overflowMessages[index]!.exec(message);
  const numbers = [match?.[1], match?.[2]].map((value) =>
    value === undefined ? undefined : Number(value),
  );
  const [tokens, limit] = index === 2 ? [numbers[1], numbers[0]] : numbers;
  return {
    description:
      tokens !== undefined && limit !== undefined
        ? `The request exceeds the model's context window (${tokens} tokens > ${limit} maximum).`
        : limit !== undefined
          ? `The request exceeds the model's context window (${limit} maximum).`
          : "The request exceeds the model's context window.",
    ...(tokens === undefined ? {} : { tokens }),
    ...(limit === undefined ? {} : { limit }),
  };
}

export function parseUpstreamError(value: unknown): Record<string, unknown> {
  let current = value;
  const parsed: Record<string, unknown> = {};
  for (let depth = 0; depth < 8; depth++) {
    if (typeof current === "string") {
      if (current.length > 16384) break;
      try {
        current = JSON.parse(current);
      } catch {
        break;
      }
      continue;
    }
    const item = record(current);
    for (const key of [
      "code",
      "type",
      "reason",
      "message",
      "param",
      "status",
      "request_id",
      "requestId",
    ])
      if (Object.hasOwn(item, key)) parsed[key] = item[key];
    if (item.error !== undefined && item.error !== null) current = item.error;
    else if (typeof item.message === "string" && item.message.trimStart().startsWith("{"))
      current = item.message;
    else break;
  }
  return parsed;
}

export function anthropicRecoveryHint(message: unknown): string | undefined {
  if (typeof message !== "string" || message.length > 16384) return undefined;
  const reason = message
    .trim()
    .replace(/^status_code=400, /i, "")
    .replace(/^messages\.\d+\.content\.\d+: /i, "")
    .replace(/ \(request id: [A-Za-z0-9_-]+\)$/i, "");
  if (
    /^Invalid `signature` in `thinking` block\. The block is bound to a different conversation\.?$/i.test(
      reason,
    )
  )
    return "Invalid `signature` in `thinking` block. The block is bound to a different conversation.";
  if (/^Invalid (?:`signature` in `thinking`|signature in thinking) block\.?$/i.test(reason))
    return "Invalid signature in thinking block.";
  if (
    /^(?:thinking\.)?block_binding(?:\.prefix_mismatch_behavior)?: (?:Extra inputs are not permitted|Field not allowed|Unknown field|Unsupported parameter)\.?$/i.test(
      reason,
    ) ||
    /^(?:Unknown field|Unsupported parameter|Unrecognized request argument supplied):? ['`"]?(?:thinking\.)?block_binding['`"]?\.?$/i.test(
      reason,
    ) ||
    /^(?:Unsupported|Unknown|Invalid) (?:anthropic-)?beta(?: header)?:? ['`"]?thinking-binding-controls(?:-\d{4}-\d{2}-\d{2})?['`"]?\.?$/i.test(
      reason,
    )
  )
    return "Unsupported thinking.block_binding control.";
  if (/^Tool reference '[^'\r\n]+' not found in available tools\.?$/i.test(reason))
    return "Tool reference '[redacted]' not found in available tools.";
  return undefined;
}

export function upstreamErrorDetails(
  error: Readonly<Record<string, unknown>>,
  requestId?: string,
  secrets: ReadonlyArray<string> = [],
) {
  const candidates = [error.code, error.type, error.reason];
  const embeddedEncryptedError =
    typeof error.message === "string" &&
    error.message.length <= 16384 &&
    /^code:\s*invalid_encrypted_content\s*;\s*message:\s*The encrypted content(?: for item [A-Za-z0-9_-]+)? could not be verified\.\s*Reason:\s*Encrypted content could not be decrypted or parsed\.(?:\s*\(request id: [A-Za-z0-9_-]+\))?\s*$/.test(
      error.message,
    );
  const code =
    candidates.includes("invalid_encrypted_content") || embeddedEncryptedError
      ? "invalid_encrypted_content"
      : candidates.find((value): value is string => typeof value === "string" && codes.has(value));
  const encrypted = code === "invalid_encrypted_content";
  const forcedToolThinking =
    typeof error.message === "string" &&
    /^tool_choice 'specified' is incompatible with thinking enabled(?:\s*\(request id: [A-Za-z0-9_-]+\))?\s*$/.test(
      error.message,
    );
  const unsupportedUltra =
    typeof error.message === "string" &&
    /^Invalid value: 'ultra'\. Supported values are: 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', and 'max'\.(?: \(request id: [A-Za-z0-9_-]+\))?$/.test(
      error.message,
    );
  const unsupportedForcedTool =
    typeof error.message === "string" &&
    /^(?:status_code=400, )?[A-Za-z0-9_./-]{1,128} does not support forced tool_choice; use auto or none(?:\s*\(request id: [A-Za-z0-9_-]+\))?\s*$/.test(
      error.message,
    );
  const unsupportedProtocol =
    typeof error.message === "string" &&
    error.message.length <= 16384 &&
    /(?:unsupported|unknown|unrecognized|invalid)\s+(?:protocol|endpoint|api|route)\b|\b(?:protocol|endpoint|api)\s+(?:is\s+)?not\s+(?:supported|enabled|available|implemented)\b|\bonly\s+support(?:ed|s)?\s+(?:in|on|via|by)\s+\/?v1\/|\bnot\s+supported\s+(?:in|on|by)\s+(?:the\s+)?(?:\/?v1\/(?:responses|messages|chat\/completions)|responses\s+api|messages\s+api)\b|\bdoes\s+not\s+support\s+(?:the\s+)?(?:\/?v1\/(?:responses|messages)|responses\s+api|anthropic(?:\s+messages)?|messages\s+api)\b|\binvalid\s+url\s*\(\s*post\s+\/v1\/(?:responses|messages|chat\/completions)\s*\)|\b404\s+page\s+not\s+found\b/i.test(
      error.message,
    );
  const parameter = unsupportedUltra
    ? "reasoning_effort"
    : typeof error.param === "string"
      ? /^(model|max_tokens|max_completion_tokens|reasoning_effort|service_tier|thinking|output_config|tools|messages|input)(?:\.|\[|$)/.exec(
          error.param,
        )?.[1]
      : undefined;
  const messageRequestId =
    typeof error.message === "string"
      ? /\(request id: ([A-Za-z0-9_-]+)\)\s*$/i.exec(error.message)?.[1]
      : undefined;
  const upstreamRequestId = [requestId, error.request_id, error.requestId, messageRequestId].find(
    (value): value is string =>
      typeof value === "string" &&
      (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value) ||
        /^req_[A-Za-z0-9_-]{1,96}$/.test(value)) &&
      !secrets.some(
        (secret) =>
          secret &&
          (value.includes(secret) || value.includes(secret.replace(/^(?:Bearer|Basic)\s+/i, ""))),
      ),
  );
  const details = [
    parameter ? `parameter: ${parameter}` : undefined,
    code ? `code: ${code}` : undefined,
    unsupportedUltra ? "unsupported effort; allowed maximum: max" : undefined,
    forcedToolThinking ? "Forced tool choice is incompatible with enabled thinking." : undefined,
    unsupportedForcedTool
      ? "This model does not support forced tool choice; use auto or none."
      : undefined,
    encrypted
      ? "Encrypted reasoning content could not be verified, decrypted or parsed."
      : undefined,
    upstreamRequestId ? `request ID: ${upstreamRequestId}` : undefined,
  ].filter(Boolean);
  return {
    code: unsupportedForcedTool
      ? "unsupported_forced_tool_choice"
      : forcedToolThinking
        ? "incompatible_tool_choice_thinking"
        : !encrypted && (unsupportedProtocol || code === "endpoint_not_supported")
          ? "unsupported_protocol"
          : code,
    requestId: upstreamRequestId,
    detail: details.length ? ` Rejected request (${details.join(", ")}).` : "",
  };
}
