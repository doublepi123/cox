import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";

import { parseAttachmentUuid, toSafeThreadAttachmentSegment } from "../attachmentStore.ts";

const OMP_HTML_RENDER_TOOL_NAME = "mcp__cox__html_render";
const DIRECT_HTML_RENDER_COMMAND =
  /^\s*(?:mcp-cox\s+html[_-]render|mcp__cox__html[_-]render)(?=\s|$)/;
const HELP_TOKEN = /^(?:--help(?:=|$)|-h$|help$)/;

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

export function recoverOmpHtmlRender(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (typeof item !== "object" || item === null || item.type !== "command_execution") return item;
  if (item.nativeItemRef?.driver !== "omp") return item;
  if (item.title !== "bash" && item.title !== "powershell") return item;
  if (item.status !== "completed") return item;
  if (item.outputIndicatesFailure === true) return item;
  if (item.exitCode !== undefined && item.exitCode !== 0) return item;
  if (typeof item.threadId !== "string") return item;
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
