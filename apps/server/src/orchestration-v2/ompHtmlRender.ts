import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { readHtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";

import { parseAttachmentUuid, toSafeThreadAttachmentSegment } from "../attachmentStore.ts";

const OMP_HTML_RENDER_TOOL_NAME = "mcp__cox__html_render";
const OMP_EVAL_TOOL_NAME = "eval";
const DIRECT_HTML_RENDER_COMMAND =
  /^\s*(?:mcp-cox\s+html[_-]render|mcp__cox__html[_-]render)(?=\s|$)/;
const HELP_TOKEN = /^(?:--help(?:=|$)|-h$|help$)/;
const PRINT_EVAL_HTML_RENDER = /^\s*print\s*\(\s*(?:await\s+)?cox\.html_render\s*\(/;
const DIRECT_EVAL_HTML_RENDER = /^\s*(?:return\s+(?:await\s+)?|await\s+)?cox\.html_render\s*\(/;
const MAX_HTML_RENDER_OUTPUT_BYTES = 16_384;
const CLOSING_BRACKET = { "(": ")", "[": "]", "{": "}" } as const;

type EvalLanguage = "js" | "python";
type EvalBracket = keyof typeof CLOSING_BRACKET;

function isDirectHtmlRenderCommand(command: string): boolean {
  const trimmed = command.trim();
  const match = DIRECT_HTML_RENDER_COMMAND.exec(trimmed);
  if (match === null) return false;
  const rest = trimmed.slice(match[0].length);
  if (rest.trim().length === 0) return false;
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let token = "";
  let started = false;
  for (let index = 0; index < rest.length; index += 1) {
    const char = rest[index]!;
    if (escaped) {
      if (char === "\n" || char === "\r") return false;
      escaped = false;
      started = true;
      if (token.length < 7) token += char;
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = null;
      else if (token.length < 7) token += char;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "`" || (char === "$" && rest[index + 1] === "(")) return false;
      else if (token.length < 7) token += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (char === "\n" || char === "\r") return false;
    if (/\s/.test(char)) {
      if (HELP_TOKEN.test(token)) return false;
      token = "";
      started = false;
      continue;
    }
    if ("|;&<>`".includes(char)) return false;
    if (char === "$" && rest[index + 1] === "(") return false;
    if (char === "#" && !started) return false;
    started = true;
    if (token.length < 7) token += char;
  }
  return quote === null && !escaped && !HELP_TOKEN.test(token);
}

function isThreadOwnedHtmlAttachment(threadId: string, attachmentId: string): boolean {
  const segment = toSafeThreadAttachmentSegment(threadId);
  const uuid = parseAttachmentUuid(attachmentId);
  return segment !== null && uuid !== null && attachmentId === `${segment}-${uuid}-html`;
}

function normalizeEvalLanguage(value: unknown): EvalLanguage | undefined {
  if (value === "js" || value === "javascript") return "js";
  if (value === "py" || value === "python") return "python";
  return undefined;
}

function scanEvalCall(code: string, openIndex: number, language: EvalLanguage): number | undefined {
  const stack: EvalBracket[] = ["("];
  let dict: boolean | undefined;
  let keyword = false,
    key = false,
    quote = "",
    delimiter = "";
  for (let index = openIndex + 1; index < code.length; index += 1) {
    const char = code[index]!;
    if (quote !== "") {
      if (char === "\\") index += 1;
      else if (char === "\n" || char === "\r") {
        if (delimiter.length !== 3 && quote !== "`") return undefined;
      } else if (delimiter.length === 3 ? code.startsWith(delimiter, index) : char === quote) {
        quote = "";
        index += delimiter.length - 1;
      }
      continue;
    }
    if (/\s/.test(char)) continue;
    if (dict === undefined) {
      dict = char === "{";
      if (!dict && language === "js") return undefined;
    }
    if (char === ")" && stack.length === 1) return keyword ? index : undefined;
    if (char === "'" || char === '"' || (language === "js" && char === "`")) {
      key = false;
      quote = char;
      delimiter =
        language === "python" && code.startsWith(char.repeat(3), index) ? char.repeat(3) : char;
      index += delimiter.length - 1;
      continue;
    }
    if (
      (key && char !== "}") ||
      (language === "js" && char === "/" && "/*".includes(code[index + 1] ?? "")) ||
      (language === "python" && char === "#")
    )
      return undefined;
    if (char === "(" || char === "[" || char === "{") {
      stack.push(char);
      if (dict && language === "python" && char === "{" && stack.length === 2) key = true;
      continue;
    }
    if (char === ")" || char === "]" || char === "}") {
      const top = stack.pop();
      if (top === undefined || CLOSING_BRACKET[top] !== char) return undefined;
      if (stack.length > 1 || !dict) continue;
      const close = /^\s*\)/.exec(code.slice(index + 1));
      return close === null ? undefined : index + close[0].length;
    }
    if (
      !dict &&
      stack.length === 1 &&
      char === "=" &&
      code[index + 1] !== "=" &&
      !"=!<>:".includes(code[index - 1] ?? "")
    )
      keyword = true;
    if (dict && language === "python" && stack.length === 2 && char === ",") key = true;
  }
  return undefined;
}

function isDirectEvalHtmlRenderCode(code: string, language: EvalLanguage): boolean {
  const print = PRINT_EVAL_HTML_RENDER.exec(code);
  const match = print ?? DIRECT_EVAL_HTML_RENDER.exec(code);
  if (match === null) return false;
  const end = scanEvalCall(code, match[0].length - 1, language);
  if (end === undefined) return false;
  let trailing = code.slice(end + 1);
  if (print !== null) {
    const close = /^\s*\)/.exec(trailing);
    if (close === null) return false;
    trailing = trailing.slice(close[0].length);
  }
  const rest = trailing.trim();
  return rest === "" || rest === ";";
}

function readOwnedHtmlRender(threadId: string, output: unknown) {
  if (
    typeof output !== "string" ||
    output.length > MAX_HTML_RENDER_OUTPUT_BYTES ||
    Buffer.byteLength(output, "utf8") > MAX_HTML_RENDER_OUTPUT_BYTES
  )
    return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const keys = Object.keys(parsed);
  if (keys.some((key) => key !== "htmlRender" && key !== "message") || !("htmlRender" in parsed)) {
    return undefined;
  }
  if ("message" in parsed && parsed.message !== undefined && typeof parsed.message !== "string") {
    return undefined;
  }
  const reference = readHtmlRenderReference(parsed.htmlRender);
  return reference !== undefined && isThreadOwnedHtmlAttachment(threadId, reference.attachmentId)
    ? reference
    : undefined;
}

export function recoverOmpHtmlRender(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (typeof item !== "object" || item === null) return item;
  if (item.nativeItemRef?.driver !== "omp" || item.status !== "completed") return item;
  if (typeof item.threadId !== "string") return item;
  if ("outputIndicatesFailure" in item && item.outputIndicatesFailure === true) return item;
  if (item.type === "command_execution") {
    if (item.title !== "bash" && item.title !== "powershell") return item;
    if (item.exitCode !== undefined && item.exitCode !== 0) return item;
    if (typeof item.input !== "string" || typeof item.output !== "string") return item;
    if (!isDirectHtmlRenderCommand(item.input)) return item;
    const reference = htmlRenderFromToolItem({
      toolName: OMP_HTML_RENDER_TOOL_NAME,
      output: item.output,
    });
    if (
      reference === undefined ||
      !isThreadOwnedHtmlAttachment(item.threadId, reference.attachmentId)
    ) {
      return item;
    }
    const {
      type: _type,
      description: _description,
      output: _output,
      outputOmitted: _outputOmitted,
      outputIndicatesFailure: _outputIndicatesFailure,
      exitCode: _exitCode,
      monitor: _monitor,
      ...common
    } = item;
    return {
      ...common,
      type: "dynamic_tool",
      toolName: OMP_HTML_RENDER_TOOL_NAME,
      output: { htmlRender: reference },
    };
  }
  if (item.type !== "dynamic_tool" || item.toolName !== OMP_EVAL_TOOL_NAME) return item;
  if (typeof item.input !== "object" || item.input === null || Array.isArray(item.input))
    return item;
  if (!("language" in item.input) || !("code" in item.input)) return item;
  const language = normalizeEvalLanguage(item.input.language);
  if (
    language === undefined ||
    typeof item.input.code !== "string" ||
    !isDirectEvalHtmlRenderCode(item.input.code, language)
  )
    return item;
  const reference = readOwnedHtmlRender(item.threadId, item.output);
  if (reference === undefined) return item;
  const { outputOmitted: _outputOmitted, ...common } = item;
  return {
    ...common,
    type: "dynamic_tool",
    toolName: OMP_HTML_RENDER_TOOL_NAME,
    output: { htmlRender: reference },
  };
}
