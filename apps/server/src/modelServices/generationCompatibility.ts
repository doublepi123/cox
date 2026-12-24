import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export type OptionalField = "text" | "reasoning";

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function optionalFieldsIn(body: unknown): readonly OptionalField[] {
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
  const parsed = decodeJson(trimmed);
  if (Option.isNone(parsed)) return trimmed;
  if (typeof parsed.value === "string") return parsed.value;
  const body = record(parsed.value);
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

export function unsupportedOptionalFields(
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
