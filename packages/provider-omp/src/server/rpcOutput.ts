import * as Schema from "effect/Schema";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";

export const OMP_SESSION_EVENTS = [
  "agent_start",
  "agent_end",
  "message_start",
  "message_update",
  "message_end",
  "tool_execution_start",
  "tool_execution_end",
  "auto_compaction_start",
  "auto_compaction_end",
  "manual_compaction_start",
  "manual_compaction_end",
  "auto_retry_start",
  "auto_retry_end",
  "todo_updated",
  "irc_message",
  "notice",
  "queue_update",
  "goal_updated",
  "entry_appended",
];

const OUTPUT_PREFIX = "cox-omp-output:";
const decodePayload = Schema.decodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export function createOmpOutput(challenge: string) {
  const prefix = `${OUTPUT_PREFIX}${challenge}:`;
  let enabled = false;
  return {
    get enabled() {
      return enabled;
    },
    decode(frame: PiRpcRecord): PiRpcRecord | undefined {
      if (frame.type !== "extension_ui_request") return frame;
      if (
        frame.method === "notify" &&
        typeof frame.message === "string" &&
        frame.message.startsWith(prefix)
      ) {
        const payload = frame.message.slice(prefix.length);
        if (payload === "ready") {
          enabled = true;
          return undefined;
        }
        return { type: "subagent_event", payload: decodePayload(payload) };
      }
      if (
        frame.method === "input" &&
        frame.title === prefix &&
        typeof frame.placeholder === "string"
      ) {
        const { toolCallId, toolName, partialResult } = decodePayload(frame.placeholder);
        return {
          type: "cox.omp.preview",
          id: frame.id,
          event: { type: "tool_execution_update", toolCallId, toolName, partialResult },
        };
      }
      return frame;
    },
  };
}

export const OMP_OUTPUT_EXTENSION = `\
const childArgs = (args) => {
  if (!args) return undefined;
  const { path, file_path, pattern, command, error } = args;
  return { path, file_path, pattern, command, error };
};

const childEvent = (event) => {
  const { type, toolCallId, toolName } = event;
  switch (type) {
    case "auto_retry_start":
    case "auto_retry_end":
      return event;
    case "tool_execution_start":
      return { type, toolCallId, toolName, intent: event.intent, args: childArgs(event.toolArgs ?? event.args) };
    case "tool_execution_end":
      return { type, toolCallId, toolName, result: toolName === "yield" ? event.result : undefined };
    case "message_end": {
      const msg = event.message;
      if (msg.role === "toolResult") {
        const { role, toolName, toolCallId, timestamp, isError } = msg;
        const details = toolName === "yield" ? msg.details : undefined;
        return { type, message: { role, toolName, toolCallId, timestamp, isError, details } };
      }
      if (msg.role !== "assistant" && msg.role !== "user") return;
      const { role, model, provider, usage, stopReason, errorMessage } = msg;
      const content = Array.isArray(msg.content) ? msg.content.flatMap(part => {
        if (part.type === "text") return [{ type: "text", text: part.text }];
        if (part.type !== "toolCall") return [];
        return [{ type: "toolCall", id: part.id, name: part.name, intent: part.intent, arguments: childArgs(part.arguments) }];
      }) : msg.content;
      return { type, message: { role, model, provider, usage, stopReason, errorMessage, content } };
    }
  }
};

const registerOutput = (omp, challenge) => {
  const prefix = ${JSON.stringify(OUTPUT_PREFIX)} + challenge + ":";
  const remaining = new Map();
  const encoder = new TextEncoder();
  const bytes = new Uint8Array(16 * 1024);
  let ui;
  let pending = false;
  const release = () => { pending = false; };
  omp.on("tool_execution_update", (event, ctx) => {
    if (!ui || pending || ctx.agent.kind !== "main") return;
    const { toolCallId, toolName, partialResult } = event;
    const budget = remaining.get(toolCallId) ?? 128 * 1024;
    if (budget <= 0 || !Array.isArray(partialResult?.content)) return;
    const text = partialResult.content.find(part => part.type === "text" && part.text)?.text;
    if (typeof text !== "string") return;
    const limit = Math.min(budget, bytes.length);
    const { read, written } = encoder.encodeInto(text, bytes.subarray(0, limit));
    if (!written) return;
    const preview = { content: [{ type: "text", text: text.slice(0, read) }] };
    const payload = JSON.stringify({ toolCallId, toolName, partialResult: preview });
    remaining.set(toolCallId, read < text.length ? 0 : budget - written);
    pending = true;
    void ui.input(prefix, payload).then(release, release);
  });
  omp.on("tool_execution_end", event => { remaining.delete(event.toolCallId); });
  return (context) => {
    if (typeof omp.events?.on !== "function") return;
    ui = context;
    omp.events.on("task:subagent:event", ({ id, event }) => {
      const projected = childEvent(event);
      if (projected) ui.notify(prefix + JSON.stringify({ id, event: projected }), "info");
    });
    ui.notify(prefix + "ready", "info");
  };
};
`;
