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
const decodeLoop = Schema.decodeUnknownOption(
  Schema.Struct({ loop: OrchestrationV2OmpControlResult.fields.loop }),
);

type OmpControlGoal = NonNullable<OrchestrationV2OmpControlResult["goal"]>;
type OmpControlQueueSnapshot = NonNullable<OrchestrationV2OmpControlResult["queue"]>;
type OmpControlMemory = NonNullable<OrchestrationV2OmpControlResult["memory"]>;
type OmpControlCacheMode = NonNullable<OrchestrationV2OmpControlResult["cacheWarming"]>;
type OmpControlQueueDeliveryMode = NonNullable<OrchestrationV2OmpControlResult["steeringMode"]>;
type OmpControlInterruptMode = NonNullable<OrchestrationV2OmpControlResult["interruptMode"]>;
type OmpControlLoop = NonNullable<OrchestrationV2OmpControlResult["loop"]>;
type OmpControlLoopLimit = NonNullable<OmpControlLoop["limit"]>;
type OmpControlLoopCondition = NonNullable<OmpControlLoop["condition"]>;
type OmpControlLocalMemory = NonNullable<OrchestrationV2OmpControlResult["localMemory"]>;
type OmpControlLoopStartAction = Extract<OmpControlAction, { readonly type: "loopStart" }>;
type OmpControlLocalMemoryAction = Extract<
  OmpControlAction,
  { readonly type: "localMemoryRead" | "localMemoryEdit" }
>;
interface OmpControlsOptions {
  readonly request: PiRpcConnection["request"];
  readonly send: PiRpcConnection["send"];
  readonly extension: Pick<OmpExtensionControl, "request">;
  readonly nativeThreadId: () => string | undefined;
  readonly timeoutMs?: number;
  readonly command?: (
    text: string,
    timeoutMs: number,
  ) => Effect.Effect<string, PiRpcError | PiRpcTimeoutError>;
  readonly localMemory?: (
    action: Extract<OmpControlAction, { readonly type: "localMemoryRead" | "localMemoryEdit" }>,
  ) => Effect.Effect<NonNullable<OrchestrationV2OmpControlResult["localMemory"]>, PiRpcError>;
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
  readonly model: string | undefined;
  readonly loop: OmpControlLoop | null | undefined;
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

function normalizeLoopLimit(limit: OmpControlLoop["limit"]): OmpControlLoop["limit"] {
  if (limit === undefined) return undefined;
  if (limit.kind === "iterations")
    return { kind: "iterations", initial: limit.initial, remaining: limit.remaining };
  return { kind: "duration", durationMs: limit.durationMs, deadlineMs: limit.deadlineMs };
}

function normalizeLoop(loop: OmpControlLoop): OmpControlLoop {
  const limit = normalizeLoopLimit(loop.limit);
  const condition =
    loop.condition === undefined
      ? undefined
      : { command: loop.condition.command, until: loop.condition.until };
  return {
    state: loop.state,
    ...(limit === undefined ? {} : { limit }),
    ...(condition === undefined ? {} : { condition }),
  };
}

function parseLoopValue(value: unknown): OmpControlLoop | null | undefined {
  if (value === null) return null;
  if (value === undefined || typeof value !== "object" || Array.isArray(value)) return undefined;
  const decoded = decodeLoop({ loop: value });
  if (Option.isNone(decoded)) return undefined;
  const loop = decoded.value.loop;
  if (loop === undefined || loop === null) return undefined;
  return normalizeLoop(loop);
}

function parseModelValue(value: unknown): string | undefined {
  const model = ompRecord(value);
  const provider = model.provider;
  const id = model.id;
  if (typeof provider !== "string" || typeof id !== "string") return undefined;
  if (provider.trim().length === 0 || id.trim().length === 0) return undefined;
  return `${provider}/${id}`;
}

function parseAvailableCommandNames(value: unknown): ReadonlySet<string> | undefined {
  const data = ompRecord(value);
  if (!Array.isArray(data.commands)) return undefined;
  const names = new Set<string>();
  for (const entry of data.commands) {
    const command = ompRecord(entry);
    if (typeof command.name === "string" && command.name.length > 0) names.add(command.name);
  }
  return names;
}

type ExpectedLoopLimit =
  | { readonly kind: "iterations"; readonly initial: number }
  | { readonly kind: "duration"; readonly durationMs: number };

type ParsedLoopStart =
  | {
      readonly failure: string;
    }
  | {
      readonly command: string;
      readonly limit: ExpectedLoopLimit;
      readonly condition: OmpControlLoopCondition | undefined;
    };

function parseLoopCondition(
  value: unknown,
): OmpControlLoopCondition | undefined | { readonly failure: string } {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return { failure: "The loop condition is invalid." };
  const condition = ompRecord(value);
  if (typeof condition.until !== "boolean") return { failure: "The loop condition is invalid." };
  if (typeof condition.command !== "string")
    return { failure: "The loop condition command must be non-empty text." };
  if (condition.command.length > 32_000)
    return { failure: "The loop condition command is too long." };
  if (condition.command.includes("\n") || condition.command.includes("\r"))
    return { failure: "The loop condition must be a single-line shell command." };
  if (condition.command.includes("\0"))
    return { failure: "The loop condition command is not supported." };
  const command = condition.command.trim();
  if (command.length === 0)
    return { failure: "The loop condition command must be non-empty text." };
  return { command, until: condition.until };
}

function parseLoopStartAction(action: OmpControlLoopStartAction): ParsedLoopStart {
  const limit = ompRecord(action.limit);
  const conditionResult = parseLoopCondition(action.condition);
  if (conditionResult !== undefined && "failure" in conditionResult) return conditionResult;
  const condition = conditionResult;
  const flag =
    condition === undefined
      ? ""
      : ` --${condition.until ? "until" : "while"} '${condition.command.replaceAll("'", "'\\''")}'`;
  if (limit.kind === "iterations") {
    const iterations = limit.iterations;
    if (typeof iterations !== "number" || !Number.isSafeInteger(iterations) || iterations <= 0)
      return { failure: "The loop iteration limit must be a positive integer." };
    return {
      command: `/loop ${iterations}${flag}`,
      limit: { kind: "iterations", initial: iterations },
      condition,
    };
  }
  if (limit.kind === "duration") {
    const seconds = limit.seconds;
    if (
      typeof seconds !== "number" ||
      !Number.isSafeInteger(seconds) ||
      seconds <= 0 ||
      !Number.isSafeInteger(seconds * 1000)
    )
      return { failure: "The loop duration must be a positive whole number of seconds." };
    return {
      command: `/loop ${seconds}s${flag}`,
      limit: { kind: "duration", durationMs: seconds * 1000 },
      condition,
    };
  }
  return { failure: "The loop limit is invalid." };
}

function loopLimitMatches(
  limit: OmpControlLoopLimit | undefined,
  expected: ExpectedLoopLimit,
): boolean {
  if (limit === undefined || limit.kind !== expected.kind) return false;
  if (expected.kind === "iterations")
    return (
      limit.kind === "iterations" &&
      limit.initial === expected.initial &&
      limit.remaining === expected.initial
    );
  return limit.kind === "duration" && limit.durationMs === expected.durationMs;
}

function loopConditionMatches(
  condition: OmpControlLoopCondition | undefined,
  expected: OmpControlLoopCondition | undefined,
): boolean {
  if (expected === undefined) return condition === undefined;
  return (
    condition !== undefined &&
    condition.command === expected.command &&
    condition.until === expected.until
  );
}

function sameLoopBounds(left: OmpControlLoop, right: OmpControlLoop): boolean {
  const leftLimit = left.limit;
  const rightLimit = right.limit;
  const limitsEqual =
    leftLimit === undefined
      ? rightLimit === undefined
      : rightLimit !== undefined &&
        leftLimit.kind === rightLimit.kind &&
        (leftLimit.kind === "iterations"
          ? rightLimit.kind === "iterations" &&
            leftLimit.initial === rightLimit.initial &&
            leftLimit.remaining === rightLimit.remaining
          : rightLimit.kind === "duration" &&
            leftLimit.durationMs === rightLimit.durationMs &&
            leftLimit.deadlineMs === rightLimit.deadlineMs);
  return limitsEqual && loopConditionMatches(left.condition, right.condition);
}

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
  let loopState: OmpControlLoop | null | undefined;
  let loopNotice: string | undefined;
  let loopRevision = 0;
  let commandNames: ReadonlySet<string> | undefined;
  let textToolsStatusValue: { readonly model: string; readonly status: string } | undefined;
  const request = (record: PiRpcRecord, timeout = timeoutMs) => options.request(record, timeout);

  const loadCommandNames = Effect.fnUntraced(function* (timeout: number) {
    if (commandNames !== undefined) return commandNames;
    const response = yield* request({ type: "get_available_commands" }, timeout);
    const names = parseAvailableCommandNames(response);
    if (names === undefined) return yield* error("Oh My Pi returned an invalid command catalog.");
    commandNames = names;
    return names;
  });

  const requireNativeThread = Effect.fnUntraced(function* () {
    const nativeThreadId = options.nativeThreadId();
    if (typeof nativeThreadId !== "string" || nativeThreadId.length === 0)
      return yield* error("The owning Oh My Pi session is no longer active.");
    return nativeThreadId;
  });

  const requireSlashCommand = Effect.fnUntraced(function* (state: ParsedState) {
    if (state.loop === undefined || options.command === undefined)
      return yield* error("This Oh My Pi session does not support native slash controls.");
    return options.command;
  });

  const refreshState = Effect.fnUntraced(function* (timeout = timeoutMs) {
    const startLoopRevision = loopRevision;
    const state = ompRecord(yield* request({ type: "get_state" }, timeout));
    if (Object.hasOwn(state, "goal")) goalSupported = true;
    else if (goalSupported === undefined) goalSupported = false;
    const goal = parseGoalValue(state.goal);
    if (goal === undefined) return yield* error("Oh My Pi returned an invalid goal state.");
    let parsedLoop: OmpControlLoop | null | undefined;
    if (state.loop !== undefined) {
      parsedLoop = parseLoopValue(state.loop);
      if (parsedLoop === undefined) return yield* error("Oh My Pi returned an invalid loop state.");
    }
    if (startLoopRevision === loopRevision) loopState = parsedLoop;
    const loop = loopState;
    let model: string | undefined;
    if (state.model !== undefined && state.model !== null) {
      model = parseModelValue(state.model);
      if (model === undefined) return yield* error("Oh My Pi returned an invalid model state.");
    }
    if (textToolsStatusValue !== undefined && textToolsStatusValue.model !== model)
      textToolsStatusValue = undefined;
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
      model,
      loop,
    } satisfies ParsedState;
  });

  const buildResult = (
    state: ParsedState,
    memory?: OmpControlMemory,
    localMemory?: OmpControlLocalMemory,
  ): OrchestrationV2OmpControlResult => {
    const resultLoop = loopState;
    const textToolsStatus =
      textToolsStatusValue !== undefined &&
      state.model !== undefined &&
      textToolsStatusValue.model === state.model
        ? textToolsStatusValue.status
        : undefined;
    return {
      goal: state.goal,
      queue: state.queue,
      ...(cacheWarmingOverride === undefined ? {} : { cacheWarming: cacheWarmingOverride }),
      ...(autoRetryOverride === undefined ? {} : { autoRetry: autoRetryOverride }),
      retrying,
      ...(state.steeringMode === undefined ? {} : { steeringMode: state.steeringMode }),
      ...(state.followUpMode === undefined ? {} : { followUpMode: state.followUpMode }),
      ...(state.interruptMode === undefined ? {} : { interruptMode: state.interruptMode }),
      ...(memory === undefined ? {} : { memory }),
      ...(resultLoop === undefined ? {} : { loop: resultLoop }),
      ...(loopNotice === undefined ? {} : { loopNotice }),
      ...(options.command !== undefined &&
      resultLoop !== undefined &&
      commandNames?.has("text-tools") === true &&
      state.model !== undefined
        ? { textToolsModel: state.model }
        : {}),
      ...(textToolsStatus === undefined ? {} : { textToolsStatus }),
      ...(localMemory === undefined
        ? {}
        : {
            localMemory: {
              revision: localMemory.revision,
              lessons: [...localMemory.lessons],
              ...(localMemory.summary === undefined ? {} : { summary: localMemory.summary }),
            },
          }),
      goalSupported: goalSupported === true,
    };
  };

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

  const runGoalBudget = Effect.fnUntraced(function* (
    action: Extract<OmpControlAction, { readonly type: "goalBudget" }>,
    timeout: number,
  ) {
    if (!validText(action.expectedId, 256)) return yield* error("The expected goal id is invalid.");
    if (
      action.tokenBudget !== null &&
      (typeof action.tokenBudget !== "number" ||
        !Number.isSafeInteger(action.tokenBudget) ||
        action.tokenBudget <= 0)
    )
      return yield* error("The goal token budget must be a positive integer.");
    yield* requireNativeThread();
    const before = yield* refreshState(timeout);
    if (goalSupported !== true)
      return yield* error("This Oh My Pi session does not support goals.");
    if (before.goal === null) return yield* error("There is no goal to adjust.");
    if (before.goal.id !== action.expectedId)
      return yield* error("The goal changed since this control was opened.");
    if (before.goal.status === "paused")
      return yield* error("Resume the goal before adjusting its budget.");
    if (before.goal.status === "complete") return yield* error("Goal is already complete.");
    if (before.goal.status !== "active" && before.goal.status !== "budget-limited")
      return yield* error("The goal is no longer active.");
    const runCommand = yield* requireSlashCommand(before);
    yield* runCommand(
      `/goal budget ${action.tokenBudget === null ? "off" : String(action.tokenBudget)}`,
      timeout,
    );
    const after = yield* refreshState(timeout);
    if (goalSupported !== true)
      return yield* error("This Oh My Pi session does not support goals.");
    if (after.goal === null || after.goal.id !== action.expectedId)
      return yield* error("The goal changed since this control was opened.");
    if (after.goal.status !== "active" && after.goal.status !== "budget-limited")
      return yield* error("Oh My Pi did not apply the goal budget.");
    if (action.tokenBudget === null) {
      if (after.goal.tokenBudget !== undefined)
        return yield* error("Oh My Pi did not apply the goal budget.");
    } else if (after.goal.tokenBudget !== action.tokenBudget) {
      return yield* error("Oh My Pi did not apply the goal budget.");
    }
    return buildResult(after);
  });

  const runLoopStart = Effect.fnUntraced(function* (
    action: OmpControlLoopStartAction,
    timeout: number,
  ) {
    const parsed = parseLoopStartAction(action);
    if ("failure" in parsed) return yield* error(parsed.failure);
    yield* requireNativeThread();
    const before = yield* refreshState(timeout);
    const beforeLoop = before.loop;
    if (beforeLoop === undefined)
      return yield* error("This Oh My Pi session does not support loop controls.");
    if (beforeLoop !== null) return yield* error("Loop mode is already on.");
    const runCommand = yield* requireSlashCommand(before);
    loopNotice = undefined;
    yield* runCommand(parsed.command, timeout);
    const after = yield* refreshState(timeout);
    const afterLoop = after.loop;
    if (
      afterLoop === undefined ||
      afterLoop === null ||
      afterLoop.state !== "waiting" ||
      !loopLimitMatches(afterLoop.limit, parsed.limit) ||
      !loopConditionMatches(afterLoop.condition, parsed.condition)
    )
      return yield* error("Oh My Pi did not arm the loop as requested.");
    return buildResult(after);
  });

  const runLoopOff = Effect.fnUntraced(function* (timeout: number) {
    yield* requireNativeThread();
    const before = yield* refreshState(timeout);
    const beforeLoop = before.loop;
    if (beforeLoop === undefined)
      return yield* error("This Oh My Pi session does not support loop controls.");
    if (beforeLoop === null) return buildResult(before);
    const runCommand = yield* requireSlashCommand(before);
    loopNotice = undefined;
    yield* runCommand("/loop off", timeout);
    const after = yield* refreshState(timeout);
    if (after.loop !== null) return yield* error("Oh My Pi did not turn loop mode off.");
    return buildResult(after);
  });

  const runLoopPause = Effect.fnUntraced(function* (timeout: number) {
    yield* requireNativeThread();
    const before = yield* refreshState(timeout);
    const beforeLoop = before.loop;
    if (beforeLoop === undefined)
      return yield* error("This Oh My Pi session does not support loop controls.");
    if (beforeLoop === null) return yield* error("There is no active loop to pause.");
    if (beforeLoop.state === "paused") return yield* error("Loop mode is already paused.");
    if (beforeLoop.state === "waiting")
      return yield* error("The loop is waiting for a prompt and cannot be paused.");
    if (before.queue === null) return yield* error("Oh My Pi did not report its message queue.");
    if (before.queue.steering.length > 0 || before.queue.followUp.length > 0)
      return yield* error(
        "Pause is unavailable while messages are queued. Use the regular Cox stop to interrupt and restore queued input.",
      );
    const running = beforeLoop;
    loopNotice = undefined;
    yield* request({ type: "abort" }, timeout);
    const after = yield* refreshState(timeout);
    const afterLoop = after.loop;
    if (
      afterLoop === undefined ||
      afterLoop === null ||
      afterLoop.state !== "paused" ||
      !sameLoopBounds(afterLoop, running)
    )
      return yield* error("Oh My Pi did not pause the loop.");
    return buildResult(after);
  });

  const runTextTools = Effect.fnUntraced(function* (
    action: Extract<OmpControlAction, { readonly type: "textTools" }>,
    timeout: number,
  ) {
    if (
      action.op !== "status" &&
      action.op !== "on" &&
      action.op !== "off" &&
      action.op !== "reset"
    )
      return yield* error("The text-tools operation is invalid.");
    if (!validText(action.expectedModel, 256))
      return yield* error("The expected model is invalid.");
    yield* requireNativeThread();
    const before = yield* refreshState(timeout);
    const runCommand = yield* requireSlashCommand(before);
    if (before.model === undefined)
      return yield* error("No model is selected in this Oh My Pi session.");
    if (before.model !== action.expectedModel)
      return yield* error("The model changed since this control was opened.");
    const names = yield* loadCommandNames(timeout);
    if (!names.has("text-tools"))
      return yield* error("This Oh My Pi session does not advertise the text-tools command.");
    const reply = yield* runCommand(`/text-tools ${action.op}`, timeout);
    if (typeof reply !== "string" || reply.trim().length === 0)
      return yield* error("Oh My Pi did not return a text-tools status.");
    const after = yield* refreshState(timeout);
    if (after.model === undefined)
      return yield* error("No model is selected in this Oh My Pi session.");
    if (after.model !== action.expectedModel)
      return yield* error("The model changed since this control was opened.");
    textToolsStatusValue = { model: after.model, status: reply };
    return buildResult(after);
  });

  const runLocalMemory = Effect.fnUntraced(function* (
    action: OmpControlLocalMemoryAction,
    timeout: number,
  ) {
    if (action.type === "localMemoryEdit") {
      if (!validText(action.revision, 256))
        return yield* error("The local memory revision is invalid.");
      if (
        typeof action.index !== "number" ||
        !Number.isSafeInteger(action.index) ||
        action.index < 0
      )
        return yield* error("The lesson index is invalid.");
      if (action.content !== null && !validText(action.content))
        return yield* error("The lesson content must be non-empty text.");
    }
    if (options.localMemory === undefined)
      return yield* error("Local memory is not available in this Oh My Pi session.");
    const nativeThreadId = yield* requireNativeThread();
    const raw = yield* options.extension.request(options.send, nativeThreadId, {
      type: "memoryStatus",
    });
    const decoded = decodeResult({
      goal: null,
      queue: null,
      memory: raw,
      goalSupported: false,
    });
    if (Option.isNone(decoded) || decoded.value.memory === undefined)
      return yield* error("Oh My Pi returned an invalid memory status.");
    const memory = decoded.value.memory;
    if (memory.active !== true)
      return yield* error("Memory is not active in this Oh My Pi session.");
    if (memory.backend !== "local")
      return yield* error(`Local memory is unavailable with the ${memory.backend} memory backend.`);
    const before = yield* refreshState(timeout);
    const localMemory = yield* options.localMemory(action);
    return buildResult(before, memory, localMemory);
  });

  const control = Effect.fnUntraced(function* (action: OmpControlAction) {
    switch (action.type) {
      case "inspect": {
        const state = yield* refreshState();
        if (
          options.command !== undefined &&
          state.loop !== undefined &&
          state.model !== undefined &&
          commandNames === undefined
        )
          yield* loadCommandNames(timeoutMs).pipe(Effect.orElseSucceed(() => undefined));
        return buildResult(state);
      }
      case "goal":
        return yield* runGoal(action, timeoutMs);
      case "goalBudget":
        return yield* runGoalBudget(action, timeoutMs);
      case "loopStart":
        return yield* runLoopStart(action, timeoutMs);
      case "loopOff":
        return yield* runLoopOff(timeoutMs);
      case "loopPause":
        return yield* runLoopPause(timeoutMs);
      case "textTools":
        return yield* runTextTools(action, timeoutMs);
      case "localMemoryRead":
      case "localMemoryEdit":
        return yield* runLocalMemory(action, timeoutMs);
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
      else if (event.type === "loop_updated") {
        const parsed = parseLoopValue(event.loop);
        if (parsed !== undefined) {
          loopRevision++;
          loopState = parsed;
        }
      } else if (
        event.type === "notice" &&
        event.source === "loop" &&
        typeof event.message === "string" &&
        event.message.length > 0
      ) {
        loopNotice = event.message;
      }
    },
    reset: () => {
      cacheWarmingOverride = undefined;
      autoRetryOverride = undefined;
      retrying = false;
      loopRevision++;
      loopState = undefined;
      loopNotice = undefined;
      textToolsStatusValue = undefined;
    },
  };
}
