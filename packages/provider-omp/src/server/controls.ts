import { OrchestrationV2OmpControlResult, type OmpControlAction } from "@t3tools/contracts";
import {
  PiRpcError,
  type PiRpcConnection,
  type PiRpcRecord,
  type PiRpcTimeoutError,
} from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { OmpExtensionControl } from "./extensionControl.ts";
import { ompRecord } from "./framing.ts";

const decodeGoal = Schema.decodeUnknownOption(
  Schema.Struct({ goal: OrchestrationV2OmpControlResult.fields.goal }),
);
const decodeQueue = Schema.decodeUnknownOption(
  Schema.Struct({ queue: OrchestrationV2OmpControlResult.fields.queue }),
);
const decodeResult = Schema.decodeUnknownOption(OrchestrationV2OmpControlResult);

type OmpControlGoal = NonNullable<OrchestrationV2OmpControlResult["goal"]>;
type OmpControlQueueSnapshot = NonNullable<OrchestrationV2OmpControlResult["queue"]>;
type OmpControlMemory = NonNullable<OrchestrationV2OmpControlResult["memory"]>;
type OmpControlCacheMode = NonNullable<OrchestrationV2OmpControlResult["cacheWarming"]>;
type OmpControlQueueDeliveryMode = NonNullable<OrchestrationV2OmpControlResult["steeringMode"]>;
type OmpControlInterruptMode = NonNullable<OrchestrationV2OmpControlResult["interruptMode"]>;
interface OmpControlsOptions {
  readonly request: PiRpcConnection["request"];
  readonly send: PiRpcConnection["send"];
  readonly extension: Pick<OmpExtensionControl, "request">;
  readonly nativeThreadId: () => string | undefined;
  readonly timeoutMs?: number;
}
interface OmpControls {
  readonly control: (
    action: OmpControlAction,
  ) => Effect.Effect<OrchestrationV2OmpControlResult, PiRpcError | PiRpcTimeoutError>;
  readonly observe: (event: PiRpcRecord) => void;
  readonly reset: () => void;
}

type ParsedState = {
  readonly goal: OmpControlGoal | null;
  readonly queue: OmpControlQueueSnapshot | null;
  readonly steeringMode: OmpControlQueueDeliveryMode | undefined;
  readonly followUpMode: OmpControlQueueDeliveryMode | undefined;
  readonly interruptMode: OmpControlInterruptMode | undefined;
};

const isCacheMode = (value: unknown): value is OmpControlCacheMode =>
  value === "off" || value === "streaming" || value === "idle";
const queueDeliveryMode = (value: unknown): OmpControlQueueDeliveryMode | undefined =>
  value === "all" || value === "one-at-a-time" ? value : undefined;
const interruptMode = (value: unknown): OmpControlInterruptMode | undefined =>
  value === "immediate" || value === "wait" ? value : undefined;
const validText = (value: unknown, max = 32_000): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
const error = (detail: string) => new PiRpcError({ operation: "omp-control", detail });

function parseQueueValue(value: unknown): OmpControlQueueSnapshot | null | undefined {
  if (value === null || value === undefined) return null;
  const candidate = ompRecord(value);
  const decoded = decodeQueue({
    queue: candidate.liveSteered === undefined ? { ...candidate, liveSteered: 0 } : candidate,
  });
  if (Option.isNone(decoded)) return undefined;
  const snapshot = decoded.value.queue;
  if (snapshot === null) return null;
  if (snapshot.liveSteered > snapshot.steering.length) return undefined;
  return {
    steering: [...snapshot.steering],
    followUp: [...snapshot.followUp],
    liveSteered: snapshot.liveSteered,
  };
}

function parseGoalValue(value: unknown): OmpControlGoal | null | undefined {
  if (value === null || value === undefined) return null;
  const wrapper = ompRecord(value);
  const raw = Object.hasOwn(wrapper, "goal") ? wrapper.goal : value;
  if (raw === null || raw === undefined) return null;
  const decoded = decodeGoal({ goal: raw });
  if (Option.isNone(decoded)) return undefined;
  const goal = decoded.value.goal;
  if (goal === null) return null;
  return {
    id: goal.id,
    objective: goal.objective,
    status: goal.status,
    ...(goal.tokenBudget === undefined ? {} : { tokenBudget: goal.tokenBudget }),
    tokensUsed: goal.tokensUsed,
    timeUsedSeconds: goal.timeUsedSeconds,
  };
}

export function makeOmpControls(options: OmpControlsOptions): OmpControls {
  const timeoutMs = options.timeoutMs ?? 30_000;
  let cacheWarmingOverride: OmpControlCacheMode | undefined;
  let autoRetryOverride: boolean | undefined;
  let retrying = false;
  let goalSupported: boolean | undefined;
  const request = (record: PiRpcRecord, timeout = timeoutMs) => options.request(record, timeout);

  const refreshState = Effect.fnUntraced(function* (timeout = timeoutMs) {
    const state = ompRecord(yield* request({ type: "get_state" }, timeout));
    if (Object.hasOwn(state, "goal")) goalSupported = true;
    else if (goalSupported === undefined) goalSupported = false;
    const goal = parseGoalValue(state.goal);
    if (goal === undefined) return yield* error("Oh My Pi returned an invalid goal state.");
    const parsedQueue = parseQueueValue(state.queuedMessages);
    if (parsedQueue === undefined)
      return yield* error("Oh My Pi returned an invalid message queue.");
    const steeringMode = queueDeliveryMode(state.steeringMode);
    if (
      state.steeringMode !== undefined &&
      state.steeringMode !== null &&
      steeringMode === undefined
    )
      return yield* error("Oh My Pi returned an invalid steering mode.");
    const followUpMode = queueDeliveryMode(state.followUpMode);
    if (
      state.followUpMode !== undefined &&
      state.followUpMode !== null &&
      followUpMode === undefined
    )
      return yield* error("Oh My Pi returned an invalid follow-up mode.");
    const mode = interruptMode(state.interruptMode);
    if (state.interruptMode !== undefined && state.interruptMode !== null && mode === undefined)
      return yield* error("Oh My Pi returned an invalid interrupt mode.");
    return {
      goal,
      queue: parsedQueue,
      steeringMode,
      followUpMode,
      interruptMode: mode,
    } satisfies ParsedState;
  });

  const buildResult = (
    state: ParsedState,
    memory?: OmpControlMemory,
  ): OrchestrationV2OmpControlResult => ({
    goal: state.goal,
    queue: state.queue,
    ...(cacheWarmingOverride === undefined ? {} : { cacheWarming: cacheWarmingOverride }),
    ...(autoRetryOverride === undefined ? {} : { autoRetry: autoRetryOverride }),
    retrying,
    ...(state.steeringMode === undefined ? {} : { steeringMode: state.steeringMode }),
    ...(state.followUpMode === undefined ? {} : { followUpMode: state.followUpMode }),
    ...(state.interruptMode === undefined ? {} : { interruptMode: state.interruptMode }),
    ...(memory === undefined ? {} : { memory }),
    goalSupported: goalSupported === true,
  });

  const runGoal = Effect.fnUntraced(function* (
    action: Extract<OmpControlAction, { readonly type: "goal" }>,
    timeout: number,
  ) {
    if (action.objective !== undefined && !validText(action.objective))
      return yield* error("The goal objective must be non-empty text.");
    if (
      action.tokenBudget !== undefined &&
      (!Number.isInteger(action.tokenBudget) || action.tokenBudget <= 0)
    )
      return yield* error("The goal token budget must be a positive integer.");
    if (action.expectedId !== undefined && !validText(action.expectedId, 256))
      return yield* error("The expected goal id is invalid.");
    if (
      action.op !== "create" &&
      (action.objective !== undefined || action.tokenBudget !== undefined)
    )
      return yield* error("Only creating a goal accepts an objective or token budget.");
    if (action.op === "create" && action.objective === undefined)
      return yield* error("Creating a goal requires an objective.");
    if (action.op === "get") {
      const response = ompRecord(yield* request({ type: "goal", op: "get" }, timeout));
      goalSupported = true;
      if (!Object.hasOwn(response, "goal"))
        return yield* error("Oh My Pi returned an invalid goal state.");
      const goal = parseGoalValue(response.goal);
      if (goal === undefined) return yield* error("Oh My Pi returned an invalid goal state.");
      if (action.expectedId !== undefined && goal?.id !== action.expectedId)
        return yield* error("The goal changed since this control was opened.");
      const state = yield* refreshState(timeout);
      return buildResult(state);
    }
    const before = yield* refreshState(timeout);
    if (goalSupported !== true)
      return yield* error("This Oh My Pi session does not support goals.");
    if (action.expectedId !== undefined && before.goal?.id !== action.expectedId)
      return yield* error("The goal changed since this control was opened.");
    if (action.op !== "create" && before.goal === null)
      return yield* error(`There is no goal to ${action.op}.`);
    if (
      action.op === "create" &&
      before.goal !== null &&
      before.goal.status !== "complete" &&
      before.goal.status !== "dropped"
    )
      return yield* error(
        "A goal is already set. Resume, drop or complete it before creating another.",
      );
    const command: PiRpcRecord = { type: "goal", op: action.op };
    if (action.op === "create") {
      command.objective = action.objective;
      if (action.tokenBudget !== undefined) command.token_budget = action.tokenBudget;
    }
    yield* request(command, timeout);
    const after = yield* refreshState(timeout);
    return buildResult(after);
  });

  const runRemove = Effect.fnUntraced(function* (
    action: Extract<OmpControlAction, { readonly type: "remove" }>,
    timeout: number,
  ) {
    if (!validText(action.message))
      return yield* error("The message to remove must be non-empty text.");
    const before = yield* refreshState(timeout);
    if (before.queue === null) return yield* error("Oh My Pi did not report its message queue.");
    const live = before.queue.steering.slice(0, before.queue.liveSteered);
    const queued =
      action.queue === "steering"
        ? before.queue.steering.slice(before.queue.liveSteered)
        : before.queue.followUp;
    if (queued.filter((message) => message === action.message).length > 1)
      return yield* error(
        `More than one queued ${
          action.queue === "steering" ? "steering" : "follow-up"
        } message has this text.`,
      );
    if (!queued.includes(action.message)) {
      if (action.queue === "steering" && live.includes(action.message))
        return yield* error(
          "This steering message is already being delivered and cannot be removed.",
        );
      return yield* error("This message is no longer queued.");
    }
    const response = ompRecord(
      yield* request(
        { type: "remove_queued_message", queue: action.queue, message: action.message },
        timeout,
      ),
    );
    if (response.removed !== true) {
      const after = yield* refreshState(timeout).pipe(Effect.orElseSucceed(() => undefined));
      const stillQueued =
        after !== undefined &&
        after.queue !== null &&
        (action.queue === "steering"
          ? after.queue.steering.includes(action.message)
          : after.queue.followUp.includes(action.message));
      return yield* error(
        stillQueued
          ? "This message is already being delivered and cannot be removed."
          : "This message is no longer queued.",
      );
    }
    return buildResult(yield* refreshState(timeout));
  });

  const runPromote = Effect.fnUntraced(function* (
    action: Extract<OmpControlAction, { readonly type: "promote" }>,
    timeout: number,
  ) {
    if (!validText(action.message))
      return yield* error("The message to promote must be non-empty text.");
    const before = yield* refreshState(timeout);
    if (before.queue === null) return yield* error("Oh My Pi did not report its message queue.");
    const matches = before.queue.followUp.filter((message) => message === action.message).length;
    if (matches > 1) return yield* error("More than one queued follow-up message has this text.");
    if (matches === 0) {
      if (before.queue.steering.includes(action.message))
        return yield* error("Only a queued follow-up message can be promoted.");
      return yield* error("This message is no longer queued.");
    }
    const response = ompRecord(
      yield* request({ type: "promote_queued_message", message: action.message }, timeout),
    );
    if (response.promoted !== true) {
      const after = yield* refreshState(timeout).pipe(Effect.orElseSucceed(() => undefined));
      const stillQueued =
        after !== undefined &&
        after.queue !== null &&
        after.queue.followUp.includes(action.message);
      return yield* error(
        stillQueued
          ? "This follow-up is already being delivered and cannot be promoted."
          : "This message is no longer queued.",
      );
    }
    return buildResult(yield* refreshState(timeout));
  });

  const runCache = Effect.fnUntraced(function* (
    action: Extract<OmpControlAction, { readonly type: "cache" }>,
    timeout: number,
  ) {
    if (!isCacheMode(action.mode)) return yield* error("Invalid cache warming mode.");
    const response = ompRecord(
      yield* request({ type: "set_cache_warming", mode: action.mode }, timeout),
    );
    if (!isCacheMode(response.mode))
      return yield* error("Oh My Pi did not confirm the cache warming mode.");
    cacheWarmingOverride = response.mode;
    return buildResult(yield* refreshState(timeout));
  });

  const runRetry = Effect.fnUntraced(function* (
    action: Extract<OmpControlAction, { readonly type: "retry" }>,
    timeout: number,
  ) {
    if (typeof action.enabled !== "boolean") return yield* error("Invalid auto-retry setting.");
    yield* request({ type: "set_auto_retry", enabled: action.enabled }, timeout);
    autoRetryOverride = action.enabled;
    return buildResult(yield* refreshState(timeout));
  });

  const runAbortRetry = Effect.fnUntraced(function* (timeout: number) {
    yield* request({ type: "abort_retry" }, timeout);
    return buildResult(yield* refreshState(timeout));
  });

  const runMode = Effect.fnUntraced(function* (
    action: Extract<
      OmpControlAction,
      { readonly type: "steeringMode" | "followUpMode" | "interruptMode" }
    >,
    timeout: number,
  ) {
    if (action.type === "interruptMode") {
      if (action.mode !== "wait" && action.mode !== "immediate")
        return yield* error("Invalid interrupt mode.");
      yield* request({ type: "set_interrupt_mode", mode: action.mode }, timeout);
      const state = yield* refreshState(timeout);
      if (state.interruptMode !== undefined && state.interruptMode !== action.mode)
        return yield* error("Oh My Pi did not apply the interrupt mode.");
      return buildResult(state);
    }
    if (action.mode !== "all" && action.mode !== "one-at-a-time")
      return yield* error("Invalid queue delivery mode.");
    yield* request(
      action.type === "steeringMode"
        ? { type: "set_steering_mode", mode: action.mode }
        : { type: "set_follow_up_mode", mode: action.mode },
      timeout,
    );
    const state = yield* refreshState(timeout);
    const applied = action.type === "steeringMode" ? state.steeringMode : state.followUpMode;
    if (applied !== undefined && applied !== action.mode)
      return yield* error(
        `Oh My Pi did not apply the ${action.type === "steeringMode" ? "steering" : "follow-up"} mode.`,
      );
    return buildResult(state);
  });

  const runMemory = Effect.fnUntraced(function* (
    action: Extract<
      OmpControlAction,
      { readonly type: "memoryStatus" | "memorySearch" | "memorySave" }
    >,
    timeout: number,
  ) {
    if (action.type === "memorySearch" && !validText(action.query))
      return yield* error("The memory search query must be non-empty text.");
    if (action.type === "memorySave" && !validText(action.content))
      return yield* error("The memory content must be non-empty text.");
    const nativeThreadId = options.nativeThreadId();
    if (typeof nativeThreadId !== "string" || nativeThreadId.length === 0)
      return yield* error("The owning Oh My Pi session is no longer active.");
    const before = yield* refreshState(timeout);
    const raw = yield* options.extension.request(options.send, nativeThreadId, action);
    const decoded = decodeResult({
      goal: null,
      queue: null,
      memory: raw,
      goalSupported: false,
    });
    if (Option.isNone(decoded)) return yield* error("Oh My Pi returned an invalid memory status.");
    const memory = decoded.value.memory;
    if (memory === undefined) return yield* error("Oh My Pi returned an invalid memory status.");
    return buildResult(before, memory);
  });

  const control = Effect.fnUntraced(function* (action: OmpControlAction) {
    switch (action.type) {
      case "inspect":
        return buildResult(yield* refreshState());
      case "goal":
        return yield* runGoal(action, timeoutMs);
      case "remove":
        return yield* runRemove(action, timeoutMs);
      case "promote":
        return yield* runPromote(action, timeoutMs);
      case "cache":
        return yield* runCache(action, timeoutMs);
      case "retry":
        return yield* runRetry(action, timeoutMs);
      case "abortRetry":
        return yield* runAbortRetry(timeoutMs);
      case "steeringMode":
      case "followUpMode":
      case "interruptMode":
        return yield* runMode(action, timeoutMs);
      case "memoryStatus":
      case "memorySearch":
      case "memorySave":
        return yield* runMemory(action, timeoutMs);
      default:
        return action satisfies never;
    }
  });

  return {
    control,
    observe: (event) => {
      if (event.type === "auto_retry_start") retrying = true;
      else if (event.type === "auto_retry_end") retrying = false;
    },
    reset: () => {
      cacheWarmingOverride = undefined;
      autoRetryOverride = undefined;
      retrying = false;
    },
  };
}
