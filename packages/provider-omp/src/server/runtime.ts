import * as Deferred from "effect/Deferred";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { OmpControlAction, type OrchestrationV2OmoSubagentConsoleResult } from "@t3tools/contracts";
import {
  makePiRpcConnection,
  PiRpcError,
  PiRpcTimeoutError,
  type PiRpcConnection,
  type PiRpcRecord,
  type PiRpcSpawnOptions,
} from "@t3tools/provider-pi/server";
import { OmpFrameDecoder, OmpPromptFrames, ompRecord } from "./framing.ts";
import { ompBtwEnrichedRecords, ompBtwFrame } from "./btw.ts";
import { ompCompactionEvent, OmpCompactionFrames } from "./compaction.ts";
import {
  OmpSubagents,
  ompSubagentMessageText,
  readOmpSubagentMessagePage,
  readOmpSubagents,
} from "./subagents.ts";
import { OmpSubagentMessages } from "./subagentExecution.ts";
import { OmpTodoUpdates } from "./todo.ts";
import { ompForkBeforeEntry } from "./session.ts";
import { makeOmpControls } from "./controls.ts";
import { makeOmpControlCommand, ompTypedPromptRefusal } from "./controlCommand.ts";
import { createOmpExtensionControl, OMP_CONTROL_CHALLENGE_ENV } from "./extensionControl.ts";
import { createOmpOutput, OMP_SESSION_EVENTS } from "./rpcOutput.ts";
import { ompHistoryRequest } from "./history.ts";
import { createOmpLocalMemory } from "./localMemory.ts";

const decodeOmpControlAction = Schema.decodeUnknownOption(OmpControlAction);

export const makeOmpRpcConnection = Effect.fn("makeOmpRpcConnection")(function* (
  options: PiRpcSpawnOptions,
  runtime?: {
    readonly btwInjectSupported?: Effect.Effect<boolean, never>;
    readonly todoUpdatedSupported?: Effect.Effect<boolean, never>;
  },
) {
  const scope = yield* Effect.scope;
  const decoder = new OmpFrameDecoder();
  const extension = createOmpExtensionControl();
  const output = createOmpOutput(extension.env[OMP_CONTROL_CHALLENGE_ENV]);
  const connection = yield* makePiRpcConnection({
    ...options,
    env: { ...options.env, ...extension.env },
    decodeIncomingRecord: (record) => {
      const frame = decoder.incoming(record, options.decodeIncomingRecord);
      return frame === undefined ? undefined : output.decode(frame);
    },
  });
  const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
  const ready = yield* Deferred.make<void, PiRpcError>();
  const agents = new OmpSubagents();
  const todos = new OmpTodoUpdates();
  const promptDispatches = new Set<string>();
  const controlCommand = makeOmpControlCommand({
    send: connection.send,
    managedPrompts: () => promptDispatches,
  });
  const localMemory = createOmpLocalMemory(options);
  const controls = makeOmpControls({
    request: connection.request,
    send: connection.send,
    extension,
    command: controlCommand.command,
    localMemory,
    nativeThreadId: () =>
      typeof todos.nativeThreadId === "string" ? todos.nativeThreadId : undefined,
  });
  const prompts = new OmpPromptFrames();
  const compactions = new OmpCompactionFrames();
  let stopped = false;
  let canContinueOmoHistory = false;
  let localHandoffSupported: boolean | undefined;
  let btwInjectSupportedValue: boolean | undefined;
  let todoUpdatedSupportedValue: boolean | undefined;
  const btwInjectSupported = Effect.gen(function* () {
    if (btwInjectSupportedValue !== undefined) return btwInjectSupportedValue;
    const supported =
      runtime?.btwInjectSupported === undefined
        ? false
        : yield* runtime.btwInjectSupported.pipe(Effect.orElseSucceed(() => false));
    btwInjectSupportedValue = supported;
    return supported;
  });
  const todoUpdatedSupported = Effect.gen(function* () {
    if (todoUpdatedSupportedValue !== undefined) return todoUpdatedSupportedValue;
    const supported =
      runtime?.todoUpdatedSupported === undefined
        ? true
        : yield* runtime.todoUpdatedSupported.pipe(Effect.orElseSucceed(() => false));
    todoUpdatedSupportedValue = supported;
    return supported;
  });
  const reset = (options?: { readonly sessionChanged?: boolean }) => {
    todos.reset();
    agents.reset();
    if (options?.sessionChanged !== false) controls.reset();
    controlCommand.reset();
    promptDispatches.clear();
    extension.reset();
    prompts.reset();
    compactions.reset();
    stopped = false;
    localHandoffSupported = undefined;
  };
  const bind = (
    value: unknown,
    options?: { readonly sessionChanged?: boolean },
  ): PiRpcRecord & { readonly generation: string; readonly revision: number } => {
    const next = ompRecord(value);
    if (!todos.matches(next)) reset(options);
    return todos.bind(next);
  };
  const refreshTodos = Effect.fnUntraced(function* () {
    const epoch = todos.generation;
    const result = yield* connection.request({ type: "get_state" });
    if (epoch !== todos.generation) return;
    const snapshot = bind(result);
    yield* Queue.offer(events, {
      type: "extension_event",
      name: "cox.omp.todo.updated",
      data: snapshot,
    });
  });
  const prompt = Effect.fnUntraced(function* (
    record: PiRpcRecord,
    deferred?: Deferred.Deferred<unknown, PiRpcError>,
  ) {
    const refusal = ompTypedPromptRefusal(record.message);
    if (refusal !== undefined)
      return yield* new PiRpcError({ operation: "prompt", detail: refusal });
    const id = prompts.begin(record, deferred);
    promptDispatches.add(id);
    stopped = false;
    yield* connection.send({ ...record, id }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          prompts.remove(id);
          promptDispatches.delete(id);
        }),
      ),
    );
    return id;
  });
  const subagentConsole = Effect.fnUntraced(function* (value: unknown, timeoutMs: number) {
    const input = ompRecord(value);
    const { action, taskId, nativeThreadId, message, transcriptFromByte, requestedAt } = input;
    const readonly = { canSend: false, canStop: false };
    const denied = (detail: string) => new PiRpcError({ operation: "subagent-console", detail });
    if (
      typeof nativeThreadId !== "string" ||
      nativeThreadId !== todos.nativeThreadId ||
      typeof taskId !== "string" ||
      taskId.length === 0 ||
      (action !== "inspect" && action !== "send" && action !== "stop") ||
      (action === "send" &&
        (typeof message !== "string" || message.trim().length === 0 || message.length > 32_000)) ||
      (transcriptFromByte !== undefined &&
        (typeof transcriptFromByte !== "number" ||
          !Number.isInteger(transcriptFromByte) ||
          transcriptFromByte < 0)) ||
      (requestedAt !== undefined &&
        (typeof requestedAt !== "number" || !Number.isFinite(requestedAt) || requestedAt < 0))
    ) {
      if (action === "inspect") return readonly;
      return yield* denied(
        action === "redispatch"
          ? "Oh My Pi cannot redispatch a subagent."
          : "Invalid Oh My Pi subagent console request.",
      );
    }
    const roster = readOmpSubagents(
      yield* connection.request({ type: "get_subagents" }, timeoutMs),
    );
    if (roster === undefined) {
      if (action === "inspect") return readonly;
      return yield* denied("Invalid Oh My Pi subagent list response.");
    }
    const agent =
      roster.find((candidate) => candidate.id === taskId) ??
      (action === "inspect" ? agents.retainedTerminal(taskId) : undefined);
    if (agent === undefined) {
      if (action === "inspect") return readonly;
      return yield* denied("The Oh My Pi subagent is no longer listed by this session.");
    }
    const superseded = typeof requestedAt === "number" && agents.startedAfter(taskId, requestedAt);
    const active = !superseded && (agent.status === "pending" || agent.status === "running");
    if (action === "inspect") {
      let transcript:
        | NonNullable<OrchestrationV2OmoSubagentConsoleResult["transcript"]>
        | undefined;
      let transcriptNextByte: number | undefined;
      let messages = new OmpSubagentMessages();
      if (typeof agent.sessionFile === "string" && agent.sessionFile.length > 0) {
        const entries: NonNullable<typeof transcript>["entries"][number][] = [];
        let characters = 0;
        let truncated = false;
        let cursor = typeof transcriptFromByte === "number" ? transcriptFromByte : 0;
        for (let pageIndex = 0; pageIndex < 16; pageIndex++) {
          const page = readOmpSubagentMessagePage(
            yield* connection.request(
              {
                type: "get_subagent_messages",
                subagentId: taskId,
                fromByte: cursor,
              },
              timeoutMs,
            ),
          );
          if (page === undefined || page.sessionFile !== agent.sessionFile)
            return yield* denied("Invalid Oh My Pi subagent transcript response.");
          if (page.fromByte !== cursor) {
            if (!page.reset) break;
            entries.length = 0;
            characters = 0;
            messages = new OmpSubagentMessages();
            cursor = page.fromByte;
          }
          const pageEntries: Array<{
            readonly kind: "assistant" | "tool" | "error";
            readonly text: string;
            readonly toolName?: string;
            readonly isError?: boolean;
            readonly characters: number;
          }> = [];
          let pageCharacters = 0;
          for (const item of page.messages) {
            if (item.role !== "assistant" && item.role !== "toolResult") continue;
            const toolName =
              typeof item.toolName === "string" ? item.toolName.slice(0, 256) : undefined;
            if (item.role === "toolResult" && !toolName?.trim()) continue;
            const text = ompSubagentMessageText(item);
            if (!transcriptFromByte && item.role === "assistant") messages.addUsage(item.usage);
            const entryCharacters = text.length + (toolName?.length ?? 0);
            pageCharacters += entryCharacters;
            pageEntries.push({
              kind:
                item.role === "toolResult"
                  ? "tool"
                  : item.stopReason === "error"
                    ? "error"
                    : "assistant",
              text,
              ...(toolName === undefined ? {} : { toolName, isError: item.isError === true }),
              characters: entryCharacters,
            });
          }
          const exceeds =
            entries.length + pageEntries.length > 200 || characters + pageCharacters > 48_000;
          if (exceeds && entries.length > 0) {
            truncated = true;
            transcriptNextByte = cursor;
            break;
          }
          for (const entry of pageEntries) {
            const { characters: entryCharacters, ...value } = entry;
            entries.push({ index: entries.length, ...value });
            characters += entryCharacters;
          }
          const previous = cursor;
          cursor = page.nextByte;
          if (cursor <= previous) break;
          if (pageIndex === 15) {
            truncated = true;
            transcriptNextByte = cursor;
            break;
          }
        }
        transcript = { entries, truncated };
      }
      const usage = !transcriptFromByte && !transcript?.truncated ? messages.usage : undefined;
      return {
        canSend: active,
        canStop: active,
        ...(usage?.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens }),
        ...(usage?.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
        ...(transcript === undefined ? {} : { transcript }),
        ...(transcriptNextByte === undefined ? {} : { transcriptNextByte }),
      };
    }
    if (superseded) return yield* denied("The Oh My Pi subagent was replaced by a newer run.");
    if (!active) return yield* denied("The Oh My Pi subagent is no longer running.");
    const latestRoster = readOmpSubagents(
      yield* connection.request({ type: "get_subagents" }, timeoutMs),
    );
    if (latestRoster === undefined)
      return yield* denied("Invalid Oh My Pi subagent list response.");
    if (typeof requestedAt === "number" && agents.startedAfter(taskId, requestedAt))
      return yield* denied("The Oh My Pi subagent was replaced by a newer run.");
    const latest = latestRoster.find((candidate) => candidate.id === taskId);
    if (latest === undefined)
      return yield* denied("The Oh My Pi subagent is no longer listed by this session.");
    if (latest.status !== "pending" && latest.status !== "running")
      return yield* denied("The Oh My Pi subagent is no longer running.");
    if (
      agent.sessionFile !== undefined &&
      latest.sessionFile !== undefined &&
      agent.sessionFile !== latest.sessionFile
    )
      return yield* denied("The Oh My Pi subagent was replaced by a newer run.");
    if (action === "send") {
      if (typeof message !== "string" || message.trim().length === 0)
        return yield* denied("Invalid Oh My Pi subagent console request.");
      yield* connection
        .request({ type: "steer_subagent", subagentId: taskId, message }, timeoutMs)
        .pipe(
          Effect.mapError((cause) =>
            cause._tag === "PiRpcError" && cause.detail !== undefined
              ? denied(cause.detail)
              : denied(
                  "Oh My Pi did not confirm delivery. Check the subagent before trying again.",
                ),
          ),
        );
      return { canSend: true, canStop: true };
    }
    yield* connection
      .request({ type: "cancel_subagent", subagentId: taskId }, timeoutMs)
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "PiRpcError" && cause.detail !== undefined
            ? denied(cause.detail)
            : denied(
                "Oh My Pi did not confirm cancellation. Check the subagent before trying again.",
              ),
        ),
      );
    return readonly;
  });
  const supportsLocalHandoff = Effect.fnUntraced(function* (timeoutMs: number) {
    if (localHandoffSupported !== undefined) return localHandoffSupported;
    const response = ompRecord(
      yield* connection.request({ type: "get_available_commands" }, timeoutMs),
    );
    const commands = Array.isArray(response.commands) ? response.commands.map(ompRecord) : [];
    const handoff = commands.find((command) => command.name === "handoff");
    const description = typeof handoff?.description === "string" ? handoff.description : "";
    localHandoffSupported =
      description.includes("--local") || description.toLowerCase().includes("model-free");
    return localHandoffSupported;
  });
  const handoff = Effect.fnUntraced(function* (value: unknown, timeoutMs: number) {
    const input = ompRecord(value);
    const nativeThreadId = input.nativeThreadId;
    const local = input.local === true;
    const customInstructions =
      typeof input.customInstructions === "string" ? input.customInstructions : undefined;
    const denied = (detail: string) => new PiRpcError({ operation: "handoff", detail });
    if (typeof nativeThreadId !== "string" || nativeThreadId !== todos.nativeThreadId)
      return yield* denied("The owning Oh My Pi session is no longer active.");
    if (local && customInstructions !== undefined && customInstructions.trim().length > 0)
      return yield* denied("Local handoff does not take custom instructions.");
    if (local && !(yield* supportsLocalHandoff(timeoutMs)))
      return yield* denied(
        "This Oh My Pi version cannot save a local handoff brief without a model call. Generate a handoff with the model or update Oh My Pi.",
      );
    const response = yield* connection
      .request(
        local
          ? { type: "handoff", local: true }
          : {
              type: "handoff",
              ...(customInstructions === undefined ? {} : { customInstructions }),
            },
        timeoutMs,
      )
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "PiRpcError" && cause.detail !== undefined
            ? denied(cause.detail)
            : denied("Oh My Pi did not complete the handoff."),
        ),
      );
    if (response === null || response === undefined) {
      if (local) return yield* denied("Nothing to hand off yet.");
      return {};
    }
    const output = ompRecord(response);
    if (typeof output.savedPath === "string" && output.savedPath.length > 0)
      return { savedPath: output.savedPath };
    if (local) return yield* denied("Nothing to hand off yet.");
    return {};
  });
  const btwRequest = Effect.fnUntraced(function* (data: PiRpcRecord, timeoutMs: number) {
    const action = typeof data.action === "string" ? data.action : "";
    switch (action) {
      case "ask": {
        const question = typeof data.question === "string" ? data.question.trim() : "";
        if (question.length === 0)
          return yield* new PiRpcError({
            operation: "extension_request",
            detail: "A side question needs text.",
          });
        const command: PiRpcRecord = { type: "btw", question };
        if (typeof data.recordId === "string" && data.recordId.length > 0)
          command.recordId = data.recordId;
        if (typeof data.inject === "boolean" && (yield* btwInjectSupported))
          command.inject = data.inject;
        return yield* connection.request(command, timeoutMs);
      }
      case "cancel": {
        const command: PiRpcRecord = { type: "btw_cancel" };
        if (typeof data.recordId === "string" && data.recordId.length > 0)
          command.recordId = data.recordId;
        return yield* connection.request(command, timeoutMs);
      }
      case "history": {
        const result = ompRecord(yield* connection.request({ type: "get_btw_history" }, timeoutMs));
        const records = Array.isArray(result.records) ? result.records : [];
        return {
          ...result,
          records: ompBtwEnrichedRecords(records, yield* btwInjectSupported),
        };
      }
      default:
        return yield* new PiRpcError({
          operation: "extension_request",
          detail: `Unknown side question action: ${action}`,
        });
    }
  });
  const request: PiRpcConnection["request"] = Effect.fnUntraced(function* (
    record,
    timeoutMs = 30_000,
  ) {
    switch (record.type) {
      case "prompt": {
        const deferred = yield* Deferred.make<unknown, PiRpcError>();
        const id = yield* prompt(record, deferred);
        return yield* Deferred.await(deferred).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(timeoutMs),
            orElse: () => Effect.fail(new PiRpcTimeoutError({ operation: "prompt", timeoutMs })),
          }),
          Effect.onError(() => Effect.sync(() => prompts.remove(id))),
        );
      }
      case "clear_queue": {
        const result = ompRecord(
          yield* connection.request({ type: "abort_and_restore_queue" }, timeoutMs),
        );
        stopped = true;
        return Object.fromEntries(
          ["steering", "followUp"].map((key) => [
            key,
            Array.isArray(result[key])
              ? result[key]
                  .map((message) => ompRecord(message).text)
                  .filter((v): v is string => typeof v === "string")
              : [],
          ]),
        );
      }
      case "abort":
        if (stopped) {
          stopped = false;
          return undefined;
        }
        return yield* connection.request({ ...record, type: "abort_and_restore_queue" }, timeoutMs);
      case "extension_request": {
        const target = ompRecord(record.data).nativeThreadId;
        const epoch = todos.generation;
        if (record.name === "cox.omp.todo") {
          const value = yield* connection.request({ type: "get_state" }, timeoutMs);
          if (epoch !== todos.generation) return undefined;
          const snapshot = bind(value);
          return target === undefined || target === snapshot.sessionFile ? snapshot : undefined;
        }
        if (record.name === "cox.omp.tasks") {
          if (target !== todos.nativeThreadId || typeof target !== "string") return undefined;
          yield* agents.refresh(connection.request);
          return epoch === todos.generation ? agents.snapshot(target) : undefined;
        }
        if (record.name === "cox.omp.task-console") {
          return yield* subagentConsole(record.data, timeoutMs);
        }
        if (record.name === "cox.omp.handoff") {
          return yield* handoff(record.data, timeoutMs);
        }
        if (record.name === "cox.omp.btw") {
          return yield* btwRequest(ompRecord(record.data), timeoutMs);
        }
        if (record.name === "cox.omp.control") {
          const input = ompRecord(record.data);
          if (
            typeof input.nativeThreadId !== "string" ||
            input.nativeThreadId !== todos.nativeThreadId
          )
            return yield* new PiRpcError({
              operation: "extension_request",
              detail: "The owning Oh My Pi session is no longer active.",
            });
          const action = decodeOmpControlAction(input.action);
          if (Option.isNone(action))
            return yield* new PiRpcError({
              operation: "extension_request",
              detail: "Invalid Oh My Pi control action.",
            });
          return yield* controls.control(action.value);
        }
        return yield* new PiRpcError({
          operation: "extension_request",
          detail: `Unknown Cox request: ${String(record.name)}`,
        });
      }
      case "get_commands":
        return yield* connection.request({ ...record, type: "get_available_commands" }, timeoutMs);
      case "set_todos": {
        const result = yield* connection.request(record, timeoutMs);
        yield* refreshTodos();
        return result;
      }
      case "get_state":
        return bind(yield* connection.request(record, timeoutMs));
      case "new_session":
      case "switch_session":
      case "open_session":
      case "fork": {
        const command =
          record.type === "fork" && typeof record.entryId === "string"
            ? yield* ompForkBeforeEntry(
                record,
                yield* connection.request({ type: "get_entries" }, timeoutMs),
              )
            : record;
        reset();
        const result = yield* connection.request(command, timeoutMs);
        bind(yield* connection.request({ type: "get_state" }, timeoutMs));
        yield* refreshTodos();
        return result;
      }
      case "navigate_tree":
      case "edit_assistant_message": {
        const result = yield* ompHistoryRequest(
          record,
          connection,
          (edit) => {
            const nativeThreadId = todos.nativeThreadId;
            if (typeof nativeThreadId !== "string")
              return Effect.fail(
                new PiRpcError({
                  operation: "extension_request",
                  detail: "The owning Oh My Pi session is no longer active.",
                }),
              );
            return extension.request(connection.send, nativeThreadId, edit);
          },
          timeoutMs,
        );
        reset({ sessionChanged: false });
        bind(yield* connection.request({ type: "get_state" }, timeoutMs), {
          sessionChanged: false,
        });
        yield* refreshTodos();
        return result;
      }
      case "continue_from_leaf":
        if (!canContinueOmoHistory)
          return yield* new PiRpcError({
            operation: "history",
            detail: "This Oh My Pi version cannot continue from a conversation leaf.",
          });
        return yield* connection.request({ type: "resume" }, timeoutMs);
      default:
        return yield* connection.request(record, timeoutMs);
    }
  });
  const send: PiRpcConnection["send"] = Effect.fnUntraced(function* (record) {
    if (record.type === "prompt") {
      yield* prompt(record);
      return;
    }
    if (record.type === "extension_ui_response")
      return yield* connection.send(prompts.uiResponse(record));
    if (
      ["clear_queue", "abort", "get_commands", "extension_request"].includes(String(record.type))
    ) {
      const data = yield* request(record).pipe(
        Effect.mapError((cause) =>
          cause._tag === "PiRpcError"
            ? cause
            : new PiRpcError({ operation: String(record.type), cause }),
        ),
      );
      yield* Queue.offer(events, {
        type: "response",
        command: record.type,
        success: true,
        data,
        ...(record.id === undefined ? {} : { id: record.id }),
      });
      return;
    }
    yield* connection.send(record);
  });
  yield* Effect.gen(function* () {
    while (true) {
      const record = yield* Queue.take(connection.events);
      if (extension.observe(record)) continue;
      if (record.type === "cox.omp.preview") {
        yield* connection.send({ type: "extension_ui_response", id: record.id, value: "ok" });
        yield* Queue.offer(events, ompRecord(record.event));
        continue;
      }
      if (
        record.type === "response" &&
        record.command === "prompt" &&
        typeof record.id === "string"
      )
        promptDispatches.delete(record.id);
      if (controlCommand.observe(record)) continue;
      const next = compactions.mayRetryOverflow(record)
        ? yield* Queue.peek(connection.events).pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
      const event = ompCompactionEvent(record, compactions, next);
      controls.observe(event);
      const now = yield* Clock.currentTimeMillis;
      const workflowChanged = agents.observeWorkflow(event, now);
      switch (event.type) {
        case "ready":
          yield* Deferred.succeed(ready, undefined);
          break;
        case "response": {
          const acknowledgement = yield* prompts.acknowledge(event);
          if (acknowledgement !== undefined) yield* Queue.offer(events, acknowledgement);
          continue;
        }
        case "prompt_result":
          prompts.observe(event);
          continue;
        case "queue_update":
          prompts.queueUpdate(event);
          break;
        case "session_settled":
          yield* refreshTodos();
          for (const settled of prompts.settle()) yield* Queue.offer(events, settled);
          continue;
        case "subagent_lifecycle":
        case "subagent_progress":
        case "subagent_event": {
          const changed = agents.observe(event, now);
          if (
            (workflowChanged || changed !== undefined) &&
            typeof todos.nativeThreadId === "string"
          )
            yield* Queue.offer(events, agents.snapshot(todos.nativeThreadId, changed));
          continue;
        }
        case "extension_ui_request":
          yield* Queue.offer(events, prompts.uiRequest(event));
          continue;
        case "btw_record":
        case "btw_delta": {
          const frame = ompBtwFrame(event);
          if (frame !== undefined) yield* Queue.offer(events, frame);
          continue;
        }
        case "tool_execution_end":
          if (event.toolName === "todo" && event.isError !== true) yield* refreshTodos();
          break;
        case "todo_updated":
          if (yield* todoUpdatedSupported) {
            yield* refreshTodos();
            continue;
          }
          break;
      }
      if (workflowChanged && typeof todos.nativeThreadId === "string")
        yield* Queue.offer(events, agents.snapshot(todos.nativeThreadId));
      yield* Queue.offer(events, event);
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const error = new PiRpcError({ operation: "events", cause });
        yield* Deferred.fail(ready, error);
        controlCommand.reset(error);
        promptDispatches.clear();
        prompts.reset(error);
        yield* Queue.fail(events, error);
      }),
    ),
    Effect.forkIn(scope),
  );
  yield* Deferred.await(ready).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(30),
      orElse: () =>
        Effect.fail(new PiRpcError({ operation: "startup", detail: "OMP ready timed out" })),
    }),
  );
  const startupRequest = (record: PiRpcRecord) =>
    connection
      .request(record)
      .pipe(Effect.mapError((cause) => new PiRpcError({ operation: "startup", cause })));
  yield* startupRequest({ type: "negotiate_protocol", protocolVersion: 2 });
  if (!decoder.negotiated)
    return yield* new PiRpcError({
      operation: "startup",
      detail: "OMP did not confirm protocol v2",
    });
  if (output.enabled) {
    yield* startupRequest({
      type: "set_event_filter",
      events: OMP_SESSION_EVENTS,
      messageUpdates: "delta",
    });
  }
  yield* startupRequest({
    type: "set_subagent_subscription",
    level: output.enabled ? "progress" : "events",
  });
  const startupState = bind(yield* startupRequest({ type: "get_state" }));
  canContinueOmoHistory = Array.isArray(startupState.continueShortcuts);
  return {
    ...connection,
    send,
    request,
    events,
    ...(canContinueOmoHistory ? { canContinueOmoHistory: true } : {}),
  } satisfies PiRpcConnection;
});
