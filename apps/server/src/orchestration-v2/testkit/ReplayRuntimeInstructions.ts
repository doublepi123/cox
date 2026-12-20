import type { ProviderDriverKind, ProviderReplayTranscript } from "@t3tools/contracts";

import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";

export function materializeReplayTranscriptRuntimeInstructions(
  transcript: ProviderReplayTranscript,
  runtime: { readonly driver: ProviderDriverKind; readonly model: string },
): ProviderReplayTranscript {
  const harness =
    runtime.driver === "cursor"
      ? "Cursor"
      : runtime.driver === "grok"
        ? "Grok"
        : runtime.driver === "acpRegistry"
          ? "acpRegistry"
          : runtime.driver === "fx"
            ? "fx"
            : undefined;
  if (harness === undefined) return transcript;
  const sessionModels = new Map<unknown, string>();
  const sessionEfforts = new Map<unknown, string>();
  let lastRequestSessionId: unknown;
  let configUpdates = 0;
  let configUpdatesAtWrite: number | undefined;
  const notesFor = (sessionId: unknown) =>
    buildRuntimeInstructions({
      harness,
      model: sessionModels.get(sessionId) ?? runtime.model,
      reasoningEffort: sessionEfforts.get(sessionId),
    });
  let deliveredCursorNotes: string | undefined;
  let cursorAgentId: string | undefined;
  let interruptedCursorNotes:
    | {
        readonly agentId: string | undefined;
        readonly notes: string;
      }
    | undefined;
  let pendingCursorRun:
    | {
        readonly notes: string | undefined;
        readonly compact: boolean;
        compacted: boolean;
      }
    | undefined;

  return {
    ...transcript,
    entries: transcript.entries.map((entry) => {
      if (entry.type === "emit_inbound") {
        const frame = asFrame(entry.frame);
        if (runtime.driver === "cursor") {
          if (
            (frame?.type === "agent.opened" || frame?.type === "run.started") &&
            typeof frame.agentId === "string"
          ) {
            cursorAgentId = frame.agentId;
          }
          const cursorUpdate =
            frame?.type === "interaction.update" && isRecord(frame.update)
              ? frame.update
              : undefined;
          if (cursorUpdate?.type === "summary-completed" && cursorUpdate.failed !== true) {
            deliveredCursorNotes = undefined;
            if (interruptedCursorNotes?.agentId === cursorAgentId) {
              interruptedCursorNotes = undefined;
            }
            if (pendingCursorRun !== undefined) pendingCursorRun.compacted = true;
          }
          if (frame?.type === "run.completed" && pendingCursorRun !== undefined) {
            const status = isRecord(frame.result) ? frame.result.status : undefined;
            if (pendingCursorRun.compact) {
              deliveredCursorNotes = undefined;
            } else if (
              status === "finished" &&
              !pendingCursorRun.compacted &&
              pendingCursorRun.notes !== undefined
            ) {
              deliveredCursorNotes = pendingCursorRun.notes;
              interruptedCursorNotes = undefined;
            } else if (status !== "finished") {
              if (pendingCursorRun.notes !== undefined) {
                deliveredCursorNotes = undefined;
              }
              interruptedCursorNotes =
                status === "cancelled" &&
                !pendingCursorRun.compacted &&
                pendingCursorRun.notes !== undefined
                  ? { agentId: cursorAgentId, notes: pendingCursorRun.notes }
                  : undefined;
            }
            pendingCursorRun = undefined;
          }
          return entry;
        }
        const update =
          frame?.method === "session/update" && isRecord(frame.params)
            ? frame.params.update
            : undefined;
        if (isRecord(update) && update.sessionUpdate === "config_option_update") configUpdates++;
        const isConfigWriteResult =
          frame?.kind === "response" && frame.method === "session/set_config_option";
        const supersededWrite = isConfigWriteResult && configUpdatesAtWrite !== configUpdates;
        if (isConfigWriteResult) configUpdatesAtWrite = undefined;
        const configOptions =
          frame?.kind === "response" &&
          !supersededWrite &&
          isRecord(frame.result) &&
          typeof frame.method === "string" &&
          CONFIG_RESPONSE_METHODS.has(frame.method)
            ? {
                sessionId: frame.result.sessionId ?? lastRequestSessionId,
                options: Array.isArray(frame.result.configOptions)
                  ? frame.result.configOptions
                  : [],
              }
            : isRecord(update) &&
                update.sessionUpdate === "config_option_update" &&
                Array.isArray(update.configOptions) &&
                isRecord(frame?.params)
              ? { sessionId: frame.params.sessionId, options: update.configOptions }
              : undefined;
        if (configOptions !== undefined) {
          const thoughtLevel = configOptions.options.find(
            (option: unknown) =>
              isRecord(option) && option.type === "select" && option.category === "thought_level",
          );
          if (isRecord(thoughtLevel) && typeof thoughtLevel.currentValue === "string") {
            sessionEfforts.set(configOptions.sessionId, thoughtLevel.currentValue);
          } else {
            sessionEfforts.delete(configOptions.sessionId);
          }
        }
        return entry;
      }
      if (entry.type !== "expect_outbound") return entry;
      const frame = entry.frame;
      if (typeof frame !== "object" || frame === null) return entry;
      if (runtime.driver === "cursor" && "type" in frame) {
        if (frame.type === "agent.close") {
          deliveredCursorNotes = undefined;
          cursorAgentId = undefined;
          interruptedCursorNotes = undefined;
          pendingCursorRun = undefined;
          return entry;
        }
        if (frame.type === "run.resume") {
          pendingCursorRun = {
            notes:
              interruptedCursorNotes !== undefined &&
              interruptedCursorNotes.agentId === cursorAgentId
                ? interruptedCursorNotes.notes
                : undefined,
            compact: false,
            compacted: false,
          };
          return entry;
        }
        if (frame.type === "run.start") {
          if (
            ("summarize" in frame && frame.summarize === true) ||
            ("message" in frame &&
              typeof frame.message === "string" &&
              frame.message.trim() === "/compress")
          ) {
            deliveredCursorNotes = undefined;
            pendingCursorRun = { notes: undefined, compact: true, compacted: false };
            return entry;
          }
          if ("message" in frame && typeof frame.message === "string") {
            const options =
              "options" in frame && isRecord(frame.options) ? frame.options : undefined;
            const model =
              isRecord(options?.model) && typeof options.model.id === "string"
                ? options.model.id
                : runtime.model;
            const params = isRecord(options?.model) ? options.model.params : undefined;
            const effortParam = Array.isArray(params)
              ? params.find(
                  (param) =>
                    isRecord(param) &&
                    typeof param.id === "string" &&
                    ["effort", "reasoning", "reasoning_effort"].includes(param.id),
                )
              : undefined;
            const expected = buildRuntimeInstructions({
              harness,
              model,
              reasoningEffort:
                isRecord(effortParam) && typeof effortParam.value === "string"
                  ? effortParam.value
                  : undefined,
            });
            const recorded = frame.message.endsWith(expected);
            const resend = !recorded && deliveredCursorNotes !== expected;
            interruptedCursorNotes = undefined;
            pendingCursorRun = {
              notes: recorded || resend ? expected : undefined,
              compact: false,
              compacted: false,
            };
            if (!resend) return entry;
            return {
              ...entry,
              frame: {
                ...frame,
                message: frame.message.length === 0 ? expected : `${frame.message}\n\n${expected}`,
              },
            };
          }
        }
        return entry;
      }
      if (
        "method" in frame &&
        (frame.method === "session/close" || frame.method === "initialize")
      ) {
        deliveredCursorNotes = undefined;
        return entry;
      }
      const params = "params" in frame && isRecord(frame.params) ? frame.params : undefined;
      if (params !== undefined && "sessionId" in params) lastRequestSessionId = params.sessionId;
      if ("method" in frame && frame.method === "session/set_config_option") {
        configUpdatesAtWrite = configUpdates;
      }
      const selectedModel =
        "method" in frame && frame.method === "session/set_config_option"
          ? params?.configId === "model"
            ? params.value
            : undefined
          : "method" in frame && frame.method === "session/set_model"
            ? params?.modelId
            : undefined;
      if (typeof selectedModel === "string") {
        sessionModels.set(params?.sessionId, selectedModel);
        return entry;
      }
      if (
        "method" in frame &&
        frame.method === "session/prompt" &&
        "params" in frame &&
        typeof frame.params === "object" &&
        frame.params !== null &&
        "prompt" in frame.params &&
        Array.isArray(frame.params.prompt)
      ) {
        const promptSessionId = "sessionId" in frame.params ? frame.params.sessionId : undefined;
        const prompt: ReadonlyArray<unknown> = frame.params.prompt;
        const firstText = promptPartText(prompt[0])?.trim();
        if (firstText?.startsWith("/") === true) return entry;
        const lastText = promptPartText(prompt.at(-1));
        const expected = notesFor(promptSessionId);
        if (lastText === expected || lastText?.startsWith("<runtime_info>") === true) {
          return entry;
        }
        return {
          ...entry,
          frame: {
            ...frame,
            params: { ...frame.params, prompt: [...prompt, { type: "text", text: expected }] },
          },
        };
      }
      return entry;
    }),
  };
}

const CONFIG_RESPONSE_METHODS = new Set([
  "session/new",
  "session/load",
  "session/resume",
  "session/fork",
  "session/set_config_option",
]);

function promptPartText(part: unknown): string | undefined {
  return typeof part === "object" &&
    part !== null &&
    "type" in part &&
    part.type === "text" &&
    "text" in part &&
    typeof part.text === "string"
    ? part.text
    : undefined;
}

type ReplayFrame = {
  readonly type?: unknown;
  readonly agentId?: unknown;
  readonly update?: unknown;
  readonly result?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
  readonly kind?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asFrame(value: unknown): ReplayFrame | undefined {
  return isRecord(value) ? value : undefined;
}
