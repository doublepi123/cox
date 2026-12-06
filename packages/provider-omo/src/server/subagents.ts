import { ProviderNativeSubagentTranscript } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeTranscript = Schema.decodeUnknownOption(
  Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({
        index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        kind: Schema.Literals(["assistant", "tool", "error"]),
        text: Schema.String,
        toolName: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
        isError: Schema.optional(Schema.Boolean),
      }),
    ).check(Schema.isMaxLength(200)),
    truncated: Schema.Boolean,
  }),
);

export function omoTaskTranscript(value: unknown): ProviderNativeSubagentTranscript | undefined {
  const parsed = decodeTranscript(value);
  if (Option.isNone(parsed)) return undefined;
  let characters = 0;
  let previous = -1;
  let truncated = parsed.value.truncated;
  const entries = [];
  for (const entry of parsed.value.entries) {
    if (entry.index <= previous || (entry.kind === "tool" && !entry.toolName?.trim()))
      return undefined;
    previous = entry.index;
    const room = Math.max(0, 48_000 - characters);
    const text = entry.text.slice(0, room);
    const toolName = entry.toolName?.slice(0, Math.max(0, room - text.length));
    characters += text.length + (toolName?.length ?? 0);
    if (text.length < entry.text.length || toolName?.length !== entry.toolName?.length)
      truncated = true;
    entries.push({ ...entry, text, ...(toolName === undefined ? {} : { toolName }) });
    if (truncated && characters >= 48_000) break;
  }
  return { ...parsed.value, entries, truncated };
}

export const OMO_SUBAGENT_TRANSCRIPT_SOURCE = `
  const transcriptStore = typeof tasks.createTaskRecordStore === "function" && typeof tasks.defaultTranscriptReader === "function"
    ? tasks.createTaskRecordStore({ project_dir: pi.cwd, task: { state_dir: config.task?.state_dir } }) : undefined;
  let transcriptContext;
  pi.on("session_start", (_event, ctx) => { transcriptContext = ctx; });
  pi.on("session_before_switch", () => { transcriptContext = undefined; });
  pi.on("session_shutdown", () => { transcriptContext = undefined; });
  pi.rpc.handle("cox.omo.task-transcripts", data => {
    const manager = transcriptContext?.sessionManager;
    if (!transcriptStore || !manager || manager.getSessionFile() !== data?.nativeThreadId || !Array.isArray(data?.taskIds) || data.taskIds.length > 32)
      return undefined;
    const parent = manager.getSessionId();
    if (typeof parent !== "string") return undefined;
    let remaining = 512_000;
    const transcripts = [];
    for (const taskId of [...new Set(data.taskIds)]) {
      if (typeof taskId !== "string" || !/^st_[0-9a-f]{8}$/.test(taskId)) continue;
      const record = transcriptStore.load(taskId);
      if (!record || record.parent_session_id !== parent) continue;
      const read = tasks.defaultTranscriptReader({ taskId, stateDir: transcriptStore.stateDir });
      if (!Array.isArray(read?.entries)) continue;
      let characters = 0;
      let truncated = read.truncated === true;
      const entries = [];
      for (const [index, entry] of read.entries.entries()) {
        const kind = entry?.kind;
        const toolName = kind === "tool" && typeof entry.tool === "string" ? entry.tool.slice(0, 256) : undefined;
        const inputs = [entry.input, entry.args, entry.summary, entry.detail, entry.text];
        const detail = kind === "tool" ? inputs.flatMap(input => {
          if (typeof input === "string") return [input];
          if (!input || typeof input !== "object" || Array.isArray(input)) return [];
          return ["file_path", "path", "command", "pattern", "query", "url", "task_summary", "description"]
            .flatMap(key => typeof input[key] === "string" ? [input[key]] : []);
        }).join(" ").trim().slice(0, 400) : "";
        const text = kind === "assistant" ? entry.text : kind === "error" ? entry.message : kind === "tool" ? [toolName, detail].filter(Boolean).join(" ") : undefined;
        if (typeof text !== "string" || !["assistant", "error", "tool"].includes(kind) || (kind === "tool" && !toolName?.trim())) continue;
        const size = text.length + (toolName?.length || 0);
        const room = Math.min(48_000 - characters, remaining);
        if (entries.length >= 200 || room <= 0) { truncated = true; break; }
        const clippedText = text.slice(0, Math.max(0, room - (toolName?.length || 0)));
        const clippedTool = toolName?.slice(0, Math.max(0, room - clippedText.length));
        const clippedSize = clippedText.length + (clippedTool?.length || 0);
        if (clippedSize < size) truncated = true;
        characters += clippedSize;
        remaining -= clippedSize;
        entries.push({ index, kind, text: clippedText, ...(clippedTool === undefined ? {} : { toolName: clippedTool, isError: entry.is_error === true }) });
        if (truncated) break;
      }
      transcripts.push({ taskId, childSessionId: record.child_session_id, entries, truncated });
    }
    return { nativeThreadId: data.nativeThreadId, transcripts };
  });
`;
