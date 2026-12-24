import { describe, expect, it } from "@effect/vitest";
import type { OmpControlAction } from "@t3tools/contracts";
import { PiRpcError, PiRpcTimeoutError, type PiRpcRecord } from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";
import { makeOmpControls } from "./controls.ts";
import { ompRecord } from "./framing.ts";

type LocalMemorySnapshot = {
  readonly revision: string;
  readonly lessons: readonly string[];
  readonly summary?: string;
};
type LocalMemoryAction = Extract<
  OmpControlAction,
  { readonly type: "localMemoryRead" | "localMemoryEdit" }
>;
type CommandHandler = (
  text: string,
  timeoutMs: number,
  state: PiRpcRecord,
) => Effect.Effect<string, PiRpcError | PiRpcTimeoutError>;

type Goal = {
  readonly id: string;
  readonly objective: string;
  readonly status: "active" | "paused" | "budget-limited" | "complete" | "dropped";
  readonly tokenBudget?: number;
  readonly tokensUsed: number;
  readonly timeUsedSeconds: number;
};

const goalState = (goal: Goal) => ({
  enabled: goal.status === "active" || goal.status === "budget-limited",
  mode: "active",
  goal,
});

const makeHarness = (initial?: {
  readonly state?: PiRpcRecord;
  readonly nativeThreadId?: string | undefined;
  readonly noThread?: boolean;
  readonly memory?: (action: unknown) => unknown;
  readonly failRetry?: boolean;
  readonly failCacheConfirmation?: boolean;
  readonly ignoreMode?: boolean;
  readonly removeResult?: PiRpcRecord;
  readonly promoteResult?: PiRpcRecord;
  readonly extensionError?: PiRpcError;
  readonly timeoutMs?: number;
  readonly command?: CommandHandler;
  readonly commandsResult?: unknown;
  readonly commandsError?: PiRpcError | PiRpcTimeoutError;
  readonly localMemory?: (
    action: LocalMemoryAction,
  ) => Effect.Effect<LocalMemorySnapshot, PiRpcError>;
  readonly onAbort?: (state: PiRpcRecord) => void;
  readonly abortError?: PiRpcError | PiRpcTimeoutError;
  readonly onGetState?: (state: PiRpcRecord, observe: (event: PiRpcRecord) => void) => void;
}) => {
  const requests: PiRpcRecord[] = [];
  const commandRequests: Array<{ readonly text: string; readonly timeoutMs: number }> = [];
  const localMemoryRequests: LocalMemoryAction[] = [];
  const extensionRequests: Array<{ readonly nativeThreadId: string; readonly action: unknown }> =
    [];
  let observeEvent: (event: PiRpcRecord) => void = () => undefined;
  let goalSequence = 1;
  const state: PiRpcRecord = {
    sessionId: "session-1",
    sessionFile: "/session-1",
    goal: null,
    queuedMessages: { steering: [], followUp: [], liveSteered: 0 },
    steeringMode: "all",
    followUpMode: "all",
    interruptMode: "immediate",
    ...initial?.state,
  };
  const currentGoal = (): Goal | null => {
    const window = ompRecord(state.goal);
    return typeof window.goal === "object" && window.goal !== null ? (window.goal as Goal) : null;
  };
  const setGoal = (goal: Goal | null) => {
    state.goal = goal === null ? null : goalState(goal);
  };
  const queue = () => ompRecord(state.queuedMessages);
  const steering = () =>
    Array.isArray(queue().steering) ? [...(queue().steering as string[])] : [];
  const followUp = () =>
    Array.isArray(queue().followUp) ? [...(queue().followUp as string[])] : [];
  const setQueue = (nextSteering: string[], nextFollowUp: string[]) => {
    state.queuedMessages = {
      steering: nextSteering,
      followUp: nextFollowUp,
      liveSteered: queue().liveSteered ?? 0,
    };
  };
  const request = (record: PiRpcRecord): Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError> =>
    Effect.gen(function* () {
      requests.push(record);
      switch (record.type) {
        case "get_state": {
          const snapshot = structuredClone(state);
          initial?.onGetState?.(state, observeEvent);
          return snapshot;
        }
        case "get_available_commands":
          if (initial?.commandsError !== undefined) return yield* initial.commandsError;
          return (
            initial?.commandsResult ?? {
              commands: [
                { name: "loop", source: "builtin" },
                { name: "goal", source: "builtin" },
                { name: "text-tools", source: "builtin" },
              ],
            }
          );
        case "abort":
          if (initial?.abortError !== undefined) return yield* initial.abortError;
          if (initial?.onAbort !== undefined) {
            initial.onAbort(state);
            return undefined;
          }
          if (state.loop !== null && typeof state.loop === "object") {
            const loop = ompRecord(state.loop);
            if (loop.state === "running") state.loop = { ...loop, state: "paused" };
          }
          return undefined;
        case "goal": {
          const op = record.op;
          if (op === "get") return { goal: currentGoal(), state: state.goal };
          if (op === "create") {
            if (currentGoal() !== null)
              return yield* new PiRpcError({
                operation: "goal",
                detail: "A goal is already active",
              });
            const objective = typeof record.objective === "string" ? record.objective.trim() : "";
            if (objective.length === 0)
              return yield* new PiRpcError({ operation: "goal", detail: "objective required" });
            const goal: Goal = {
              id: `goal-${goalSequence++}`,
              objective,
              status: "active",
              ...(typeof record.token_budget === "number"
                ? { tokenBudget: record.token_budget }
                : {}),
              tokensUsed: 0,
              timeUsedSeconds: 0,
            };
            setGoal(goal);
            return { goal, state: state.goal };
          }
          const goal = currentGoal();
          if (goal === null)
            return yield* new PiRpcError({ operation: "goal", detail: `No goal to ${String(op)}` });
          if (op === "pause") {
            const paused = { ...goal, status: "paused" as const };
            setGoal(paused);
            return { goal: paused, state: state.goal };
          }
          if (op === "resume") {
            if (goal.status === "complete")
              return yield* new PiRpcError({ operation: "goal", detail: "Goal is complete" });
            const resumed = { ...goal, status: "active" as const };
            setGoal(resumed);
            return { goal: resumed, state: state.goal };
          }
          const dropped = { ...goal, status: "dropped" as const };
          setGoal(null);
          return { goal: dropped, state: null };
        }
        case "remove_queued_message": {
          if (initial?.removeResult !== undefined) return initial.removeResult;
          if (record.queue === "steering") {
            const current = steering();
            const live = typeof queue().liveSteered === "number" ? Number(queue().liveSteered) : 0;
            const index = current.indexOf(String(record.message), live);
            if (index < 0) return { removed: false };
            current.splice(index, 1);
            setQueue(current, followUp());
            return { removed: true };
          }
          const current = followUp();
          const index = current.indexOf(String(record.message));
          if (index < 0) return { removed: false };
          current.splice(index, 1);
          setQueue(steering(), current);
          return { removed: true };
        }
        case "promote_queued_message": {
          if (initial?.promoteResult !== undefined) return initial.promoteResult;
          const current = followUp();
          const index = current.indexOf(String(record.message));
          if (index < 0) return { promoted: false };
          current.splice(index, 1);
          setQueue([...steering(), String(record.message)], current);
          return { promoted: true };
        }
        case "set_cache_warming":
          if (initial?.failCacheConfirmation === true) return {};
          return { mode: record.mode };
        case "set_auto_retry":
          if (initial?.failRetry === true)
            return yield* new PiRpcError({ operation: "set_auto_retry", detail: "refused" });
          return undefined;
        case "abort_retry":
          return undefined;
        case "set_steering_mode":
          if (initial?.ignoreMode !== true) state.steeringMode = record.mode;
          return undefined;
        case "set_follow_up_mode":
          if (initial?.ignoreMode !== true) state.followUpMode = record.mode;
          return undefined;
        case "set_interrupt_mode":
          if (initial?.ignoreMode !== true) state.interruptMode = record.mode;
          return undefined;
        default:
          return {};
      }
    });
  const controls = makeOmpControls({
    request,
    send: () => Effect.void,
    nativeThreadId: () =>
      initial?.noThread === true ? undefined : (initial?.nativeThreadId ?? "/session-1"),
    extension: {
      request: (_send, nativeThreadId, action) =>
        Effect.gen(function* () {
          extensionRequests.push({ nativeThreadId, action });
          if (initial?.extensionError !== undefined) return yield* initial.extensionError;
          return initial?.memory?.(action) ?? {};
        }),
    },
    ...(initial?.timeoutMs === undefined ? {} : { timeoutMs: initial.timeoutMs }),
    ...(initial?.command === undefined
      ? {}
      : {
          command: (text: string, timeoutMs: number) => {
            commandRequests.push({ text, timeoutMs });
            return initial.command!(text, timeoutMs, state);
          },
        }),
    ...(initial?.localMemory === undefined
      ? {}
      : {
          localMemory: (action: LocalMemoryAction) => {
            localMemoryRequests.push(action);
            return initial.localMemory!(action);
          },
        }),
  });
  observeEvent = controls.observe;
  return { controls, requests, commandRequests, localMemoryRequests, extensionRequests, state };
};

const failureOf = (effect: Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(Effect.asVoid(effect));
    expect(failure._tag).toBe("PiRpcError");
    if (failure._tag !== "PiRpcError") throw failure;
    return failure;
  });

const timeoutOf = (effect: Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(Effect.asVoid(effect));
    expect(failure._tag).toBe("PiRpcTimeoutError");
    return failure;
  });

const activeGoal = (overrides?: Partial<Goal>): Goal => ({
  id: "goal-1",
  objective: "Ship the feature",
  status: "active",
  tokensUsed: 12,
  timeUsedSeconds: 5,
  ...overrides,
});

describe("OMP live controls", () => {
  it.effect(
    "inspects native goal, queue, modes and tracked retry state without guessing overrides",
    () =>
      Effect.gen(function* () {
        const goal = activeGoal({ tokenBudget: 100 });
        const fixture = makeHarness({
          state: {
            goal: goalState(goal),
            queuedMessages: { steering: ["live", "next"], followUp: ["later"], liveSteered: 1 },
            steeringMode: "all",
            followUpMode: "one-at-a-time",
            interruptMode: "wait",
          },
        });
        const inspected = yield* fixture.controls.control({ type: "inspect" });
        expect(inspected).toEqual({
          goal: {
            id: "goal-1",
            objective: "Ship the feature",
            status: "active",
            tokenBudget: 100,
            tokensUsed: 12,
            timeUsedSeconds: 5,
          },
          queue: { steering: ["live", "next"], followUp: ["later"], liveSteered: 1 },
          retrying: false,
          steeringMode: "all",
          followUpMode: "one-at-a-time",
          interruptMode: "wait",
          goalSupported: true,
        });
        expect("cacheWarming" in inspected).toBe(false);
        expect("autoRetry" in inspected).toBe(false);
        fixture.controls.observe({
          type: "auto_retry_start",
          attempt: 1,
          maxAttempts: 3,
          delayMs: 1,
          errorMessage: "x",
        });
        expect((yield* fixture.controls.control({ type: "inspect" })).retrying).toBe(true);
        fixture.controls.observe({ type: "auto_retry_end", success: false, attempt: 1 });
        expect((yield* fixture.controls.control({ type: "inspect" })).retrying).toBe(false);
        expect(fixture.requests.every((record) => record.type === "get_state")).toBe(true);
      }),
  );

  it.effect("guards goal lifecycle calls by objective, budget, current id and actual RPC", () =>
    Effect.gen(function* () {
      const fixture = makeHarness();
      const missingObjective = yield* failureOf(
        fixture.controls.control({ type: "goal", op: "create" }),
      );
      expect(missingObjective.detail).toContain("objective");
      const invalidBudget = yield* failureOf(
        fixture.controls.control({
          type: "goal",
          op: "create",
          objective: "Ship",
          tokenBudget: 0,
        }),
      );
      expect(invalidBudget.detail).toContain("budget");
      const noGoal = yield* failureOf(fixture.controls.control({ type: "goal", op: "pause" }));
      expect(noGoal.detail).toContain("no goal");
      expect(fixture.requests.some((record) => record.type === "goal")).toBe(false);

      const created = yield* fixture.controls.control({
        type: "goal",
        op: "create",
        objective: "Ship",
        tokenBudget: 50,
      });
      expect(created.goal).toEqual({
        id: "goal-1",
        objective: "Ship",
        status: "active",
        tokenBudget: 50,
        tokensUsed: 0,
        timeUsedSeconds: 0,
      });
      expect(fixture.requests.find((record) => record.type === "goal")).toEqual({
        type: "goal",
        op: "create",
        objective: "Ship",
        token_budget: 50,
      });
      const duplicateCreate = yield* failureOf(
        fixture.controls.control({ type: "goal", op: "create", objective: "Another" }),
      );
      expect(duplicateCreate.detail).toContain("already set");
      expect(fixture.requests.filter((record) => record.type === "goal").length).toBe(1);

      const stale = yield* failureOf(
        fixture.controls.control({ type: "goal", op: "pause", expectedId: "goal-stale" }),
      );
      expect(stale.detail).toContain("changed");
      expect(fixture.requests.filter((record) => record.type === "goal").length).toBe(1);
      const paused = yield* fixture.controls.control({
        type: "goal",
        op: "pause",
        expectedId: "goal-1",
      });
      expect(paused.goal?.status).toBe("paused");
      const resumed = yield* fixture.controls.control({
        type: "goal",
        op: "resume",
        expectedId: "goal-1",
      });
      expect(resumed.goal?.status).toBe("active");
      const fetched = yield* fixture.controls.control({
        type: "goal",
        op: "get",
        expectedId: "goal-1",
      });
      expect(fetched.goal?.id).toBe("goal-1");
      const wrongGet = yield* failureOf(
        fixture.controls.control({ type: "goal", op: "get", expectedId: "goal-2" }),
      );
      expect(wrongGet.detail).toContain("changed");
      const dropped = yield* fixture.controls.control({ type: "goal", op: "drop" });
      expect(dropped.goal).toBeNull();
      expect(
        fixture.requests.filter((record) => record.type === "goal").map((record) => record.op),
      ).toEqual(["create", "pause", "resume", "get", "get", "drop"]);
      const extraBudget = yield* failureOf(
        fixture.controls.control({ type: "goal", op: "resume", tokenBudget: 10 }),
      );
      expect(extraBudget.detail).toContain("token budget");
    }),
  );

  it.effect("omits token_budget when creating an unbudgeted goal", () =>
    Effect.gen(function* () {
      const fixture = makeHarness();
      const created = yield* fixture.controls.control({
        type: "goal",
        op: "create",
        objective: "Unbounded",
      });
      expect(created.goal?.tokenBudget).toBeUndefined();
      const command = fixture.requests.find((record) => record.type === "goal");
      expect(command).toEqual({ type: "goal", op: "create", objective: "Unbounded" });
    }),
  );

  it.effect(
    "removes and promotes the actual queued entries while respecting liveSteered and duplicates",
    () =>
      Effect.gen(function* () {
        const ambiguous = makeHarness({
          state: {
            queuedMessages: {
              steering: ["live", "keep", "keep"],
              followUp: ["later", "later"],
              liveSteered: 1,
            },
          },
        });
        const duplicateRemove = yield* failureOf(
          ambiguous.controls.control({ type: "remove", queue: "steering", message: "keep" }),
        );
        expect(duplicateRemove.detail).toContain("More than one");
        const duplicatePromote = yield* failureOf(
          ambiguous.controls.control({ type: "promote", message: "later" }),
        );
        expect(duplicatePromote.detail).toContain("More than one");
        expect(
          ambiguous.requests.some((record) =>
            ["remove_queued_message", "promote_queued_message"].includes(String(record.type)),
          ),
        ).toBe(false);

        const absentQueue = makeHarness({ state: { queuedMessages: null } });
        const absentRemove = yield* failureOf(
          absentQueue.controls.control({ type: "remove", queue: "steering", message: "keep" }),
        );
        expect(absentRemove.detail).toContain("did not report");
        const absentPromote = yield* failureOf(
          absentQueue.controls.control({ type: "promote", message: "later" }),
        );
        expect(absentPromote.detail).toContain("did not report");
        expect(
          absentQueue.requests.some((record) =>
            ["remove_queued_message", "promote_queued_message"].includes(String(record.type)),
          ),
        ).toBe(false);

        const fixture = makeHarness({
          state: {
            queuedMessages: {
              steering: ["live", "keep", "tail"],
              followUp: ["later", "next"],
              liveSteered: 1,
            },
          },
        });
        const live = yield* failureOf(
          fixture.controls.control({ type: "remove", queue: "steering", message: "live" }),
        );
        expect(live.detail).toContain("already being delivered");
        expect(fixture.requests.some((record) => record.type === "remove_queued_message")).toBe(
          false,
        );
        const liveDuplicate = makeHarness({
          state: {
            queuedMessages: { steering: ["live", "live"], followUp: [], liveSteered: 1 },
          },
        });
        const liveDuplicateRemoved = yield* liveDuplicate.controls.control({
          type: "remove",
          queue: "steering",
          message: "live",
        });
        expect(liveDuplicateRemoved.queue).toEqual({
          steering: ["live"],
          followUp: [],
          liveSteered: 1,
        });
        const removed = yield* fixture.controls.control({
          type: "remove",
          queue: "steering",
          message: "keep",
        });
        expect(removed.queue).toEqual({
          steering: ["live", "tail"],
          followUp: ["later", "next"],
          liveSteered: 1,
        });
        const remaining = yield* fixture.controls.control({
          type: "remove",
          queue: "steering",
          message: "tail",
        });
        expect(remaining.queue?.steering).toEqual(["live"]);
        const missing = yield* failureOf(
          fixture.controls.control({ type: "remove", queue: "steering", message: "gone" }),
        );
        expect(missing.detail).toContain("no longer queued");
        const promoted = yield* fixture.controls.control({ type: "promote", message: "later" });
        expect(promoted.queue).toEqual({
          steering: ["live", "later"],
          followUp: ["next"],
          liveSteered: 1,
        });
        const promoteSteering = yield* failureOf(
          fixture.controls.control({ type: "promote", message: "live" }),
        );
        expect(promoteSteering.detail).toContain("follow-up");
        const followRemoved = yield* fixture.controls.control({
          type: "remove",
          queue: "followUp",
          message: "next",
        });
        expect(followRemoved.queue?.followUp).toEqual([]);
      }),
  );

  it.effect("reports unconfirmed queue receipts instead of inventing state", () =>
    Effect.gen(function* () {
      const fixture = makeHarness({
        state: {
          queuedMessages: { steering: [], followUp: ["held"], liveSteered: 0 },
        },
        removeResult: { removed: false },
        promoteResult: { promoted: false },
      });
      const removeRefusal = yield* failureOf(
        fixture.controls.control({ type: "remove", queue: "followUp", message: "held" }),
      );
      expect(removeRefusal.detail).toContain("already being delivered");
      const promoteRefusal = yield* failureOf(
        fixture.controls.control({ type: "promote", message: "held" }),
      );
      expect(promoteRefusal.detail).toContain("already being delivered");
    }),
  );

  it.effect(
    "tracks confirmed cache and auto-retry overrides and verifies queue modes through get_state",
    () =>
      Effect.gen(function* () {
        const fixture = makeHarness();
        const cache = yield* fixture.controls.control({ type: "cache", mode: "idle" });
        expect(cache.cacheWarming).toBe("idle");
        const retry = yield* fixture.controls.control({ type: "retry", enabled: false });
        expect(retry.autoRetry).toBe(false);
        expect((yield* fixture.controls.control({ type: "inspect" })).cacheWarming).toBe("idle");
        expect((yield* fixture.controls.control({ type: "inspect" })).autoRetry).toBe(false);
        const aborted = yield* fixture.controls.control({ type: "abortRetry" });
        expect(aborted.retrying).toBe(false);
        expect(fixture.requests.some((record) => record.type === "abort_retry")).toBe(true);

        const steering = yield* fixture.controls.control({
          type: "steeringMode",
          mode: "one-at-a-time",
        });
        expect(steering.steeringMode).toBe("one-at-a-time");
        const followUp = yield* fixture.controls.control({
          type: "followUpMode",
          mode: "one-at-a-time",
        });
        expect(followUp.followUpMode).toBe("one-at-a-time");
        const interrupt = yield* fixture.controls.control({
          type: "interruptMode",
          mode: "wait",
        });
        expect(interrupt.interruptMode).toBe("wait");

        const unconfirmedCache = makeHarness({ failCacheConfirmation: true });
        const cacheFailure = yield* failureOf(
          unconfirmedCache.controls.control({ type: "cache", mode: "streaming" }),
        );
        expect(cacheFailure.detail).toContain("cache warming");
        expect(
          "cacheWarming" in (yield* unconfirmedCache.controls.control({ type: "inspect" })),
        ).toBe(false);
        const failedRetry = makeHarness({ failRetry: true });
        yield* failureOf(failedRetry.controls.control({ type: "retry", enabled: true }));
        expect("autoRetry" in (yield* failedRetry.controls.control({ type: "inspect" }))).toBe(
          false,
        );

        const ignoredMode = makeHarness({ ignoreMode: true });
        const modeFailure = yield* failureOf(
          ignoredMode.controls.control({ type: "steeringMode", mode: "one-at-a-time" }),
        );
        expect(modeFailure.detail).toContain("did not apply");
        expect((yield* ignoredMode.controls.control({ type: "inspect" })).steeringMode).toBe("all");

        const unsupportedModes = makeHarness({ ignoreMode: true });
        delete unsupportedModes.state.steeringMode;
        delete unsupportedModes.state.followUpMode;
        delete unsupportedModes.state.interruptMode;
        const unconfirmed = yield* unsupportedModes.controls.control({
          type: "steeringMode",
          mode: "all",
        });
        expect(unconfirmed.steeringMode).toBeUndefined();
        const interruptUnconfirmed = yield* unsupportedModes.controls.control({
          type: "interruptMode",
          mode: "wait",
        });
        expect(interruptUnconfirmed.interruptMode).toBeUndefined();
      }),
  );

  it.effect("clears confirmed overrides on reset and keeps reporting native state", () =>
    Effect.gen(function* () {
      const fixture = makeHarness({ state: { steeringMode: "one-at-a-time" } });
      yield* fixture.controls.control({ type: "cache", mode: "streaming" });
      yield* fixture.controls.control({ type: "retry", enabled: true });
      fixture.controls.observe({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 2,
        delayMs: 0,
        errorMessage: "x",
      });
      fixture.controls.reset();
      const result = yield* fixture.controls.control({ type: "inspect" });
      expect(result.cacheWarming).toBeUndefined();
      expect(result.autoRetry).toBeUndefined();
      expect(result.retrying).toBe(false);
      expect(result.steeringMode).toBe("one-at-a-time");
    }),
  );

  it.effect("routes memory operations through the private extension bound to the live thread", () =>
    Effect.gen(function* () {
      const memoryResult = {
        backend: "local",
        active: true,
        writable: true,
        searchable: true,
        scope: "project",
        items: [{ content: "Remember this", source: "session" }],
        stored: 1,
        queued: false,
      };
      const fixture = makeHarness({
        state: {
          goal: goalState(activeGoal()),
          queuedMessages: { steering: [], followUp: [], liveSteered: 0 },
        },
        memory: () => memoryResult,
      });
      const searched = yield* fixture.controls.control({
        type: "memorySearch",
        query: "Remember",
      });
      expect(searched.memory).toEqual(memoryResult);
      expect(searched.goal?.id).toBe("goal-1");
      expect(fixture.extensionRequests).toEqual([
        { nativeThreadId: "/session-1", action: { type: "memorySearch", query: "Remember" } },
      ]);
      const saved = yield* fixture.controls.control({ type: "memorySave", content: "Save me" });
      expect(saved.memory?.stored).toBe(1);
      expect(fixture.extensionRequests.at(-1)?.action).toEqual({
        type: "memorySave",
        content: "Save me",
      });
      expect(fixture.requests.every((record) => record.type === "get_state")).toBe(true);

      const invalidText = yield* failureOf(
        fixture.controls.control({ type: "memorySearch", query: "   " }),
      );
      expect(invalidText.detail).toContain("non-empty");
      const invalidShape = makeHarness({ memory: () => ({ backend: "local" }) });
      const shapeFailure = yield* failureOf(
        invalidShape.controls.control({ type: "memoryStatus" }),
      );
      expect(shapeFailure.detail).toContain("invalid memory");
      const extensionFailure = makeHarness({
        extensionError: new PiRpcError({ operation: "extension_request", detail: "offline" }),
      });
      const failure = yield* failureOf(extensionFailure.controls.control({ type: "memoryStatus" }));
      expect(failure.detail).toBe("offline");
      const noThread = makeHarness({ noThread: true });
      const threadFailure = yield* failureOf(noThread.controls.control({ type: "memoryStatus" }));
      expect(threadFailure.detail).toContain("no longer active");
      expect(noThread.requests).toEqual([]);
      expect(noThread.extensionRequests).toEqual([]);
    }),
  );

  it.effect("rejects malformed native state rather than reporting false controls", () =>
    Effect.gen(function* () {
      const badQueue = makeHarness({
        state: { queuedMessages: { steering: [], followUp: [], liveSteered: 1 } },
      });
      const queueFailure = yield* failureOf(badQueue.controls.control({ type: "inspect" }));
      expect(queueFailure.detail).toContain("invalid message queue");
      const badGoal = makeHarness({
        state: {
          goal: {
            enabled: true,
            mode: "active",
            goal: { id: "x", objective: "y", status: "unknown", tokensUsed: 0, timeUsedSeconds: 0 },
          },
        },
      });
      const goalFailure = yield* failureOf(badGoal.controls.control({ type: "inspect" }));
      expect(goalFailure.detail).toContain("invalid goal");
      const badMode = makeHarness({ state: { steeringMode: "sometimes" } });
      const modeFailure = yield* failureOf(badMode.controls.control({ type: "inspect" }));
      expect(modeFailure.detail).toContain("invalid steering mode");
      const missingGoal = makeHarness();
      delete missingGoal.state.goal;
      const missing = yield* missingGoal.controls.control({ type: "inspect" });
      expect(missing.goal).toBeNull();
      expect(missing.goalSupported).toBe(false);
    }),
  );

  it.effect("tracks native loop state, loop updates and loop notices until reset", () =>
    Effect.gen(function* () {
      const running = {
        state: "running",
        limit: { kind: "iterations", initial: 3, remaining: 2 },
        condition: { command: "bun test", until: true },
      };
      const fixture = makeHarness({ state: { loop: running } });
      expect((yield* fixture.controls.control({ type: "inspect" })).loop).toEqual(running);
      const paused = { ...running, state: "paused" };
      fixture.state.loop = paused;
      fixture.controls.observe({ type: "loop_updated", loop: paused });
      fixture.controls.observe({
        type: "notice",
        source: "loop",
        level: "info",
        message: "Loop limit reached. Loop mode disabled.",
      });
      const observed = yield* fixture.controls.control({ type: "inspect" });
      expect(observed.loop).toEqual(paused);
      expect(observed.loopNotice).toBe("Loop limit reached. Loop mode disabled.");
      fixture.controls.observe({
        type: "notice",
        source: "session-persistence",
        level: "warning",
        message: "Other notice",
      });
      expect((yield* fixture.controls.control({ type: "inspect" })).loopNotice).toBe(
        "Loop limit reached. Loop mode disabled.",
      );
      fixture.state.loop = null;
      fixture.controls.observe({ type: "loop_updated", loop: null });
      expect((yield* fixture.controls.control({ type: "inspect" })).loop).toBeNull();
      fixture.controls.observe({ type: "loop_updated", loop: { state: "broken" } });
      expect((yield* fixture.controls.control({ type: "inspect" })).loop).toBeNull();
      fixture.state.loop = running;
      fixture.controls.reset();
      const afterReset = yield* fixture.controls.control({ type: "inspect" });
      expect(afterReset.loop).toEqual(running);
      expect(afterReset.loopNotice).toBeUndefined();
      const unsupported = yield* makeHarness().controls.control({ type: "inspect" });
      expect("loop" in unsupported).toBe(false);
      const off = makeHarness({ state: { loop: null } });
      expect((yield* off.controls.control({ type: "inspect" })).loop).toBeNull();
      const invalid = makeHarness({ state: { loop: { state: "weird" } } });
      const invalidFailure = yield* failureOf(invalid.controls.control({ type: "inspect" }));
      expect(invalidFailure.detail).toContain("invalid loop");
    }),
  );

  it.effect("prefers loop updates racing get_state and refreshes authoritative loop state", () =>
    Effect.gen(function* () {
      const running = {
        state: "running",
        limit: { kind: "iterations", initial: 3, remaining: 2 },
        condition: { command: "bun test", until: true },
      };
      const paused = { ...running, state: "paused" };

      let racing = true;
      const first = makeHarness({
        state: { loop: running },
        onGetState: (state, observe) => {
          if (!racing) return;
          racing = false;
          observe({ type: "loop_updated", loop: paused });
          state.loop = paused;
        },
      });
      expect((yield* first.controls.control({ type: "inspect" })).loop).toEqual(paused);
      expect((yield* first.controls.control({ type: "inspect" })).loop).toEqual(paused);

      let racingOff = true;
      const second = makeHarness({
        state: { loop: running },
        onGetState: (_state, observe) => {
          if (!racingOff) return;
          racingOff = false;
          observe({ type: "loop_updated", loop: null });
        },
      });
      expect((yield* second.controls.control({ type: "inspect" })).loop).toBeNull();
      expect((yield* second.controls.control({ type: "inspect" })).loop).toEqual(running);

      const stale = makeHarness({ state: { loop: running } });
      stale.controls.observe({ type: "loop_updated", loop: paused });
      stale.state.loop = null;
      expect((yield* stale.controls.control({ type: "inspect" })).loop).toBeNull();

      let racingThenOff = true;
      const third = makeHarness({
        state: { loop: running },
        onGetState: (_state, observe) => {
          if (!racingThenOff) return;
          racingThenOff = false;
          observe({ type: "loop_updated", loop: paused });
        },
      });
      expect((yield* third.controls.control({ type: "inspect" })).loop).toEqual(paused);
      third.state.loop = null;
      expect((yield* third.controls.control({ type: "inspect" })).loop).toBeNull();
    }),
  );

  it.effect("arms loops with validated limits and safely quoted shell conditions", () =>
    Effect.gen(function* () {
      const fixture = makeHarness({
        state: { loop: null },
        timeoutMs: 1234,
        command: (text, _timeout, state) =>
          Effect.sync(() => {
            if (text !== "/loop 4") return "unexpected";
            state.loop = {
              state: "waiting",
              limit: { kind: "iterations", initial: 4, remaining: 4 },
            };
            return "Loop mode enabled.";
          }),
      });
      const armed = yield* fixture.controls.control({
        type: "loopStart",
        limit: { kind: "iterations", iterations: 4 },
      });
      expect(armed.loop).toEqual({
        state: "waiting",
        limit: { kind: "iterations", initial: 4, remaining: 4 },
      });
      expect(fixture.commandRequests).toEqual([{ text: "/loop 4", timeoutMs: 1234 }]);
      const alreadyOn = yield* failureOf(
        fixture.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 1 },
        }),
      );
      expect(alreadyOn.detail).toContain("already on");
      expect(fixture.commandRequests).toHaveLength(1);

      const quoted = ["'", "echo ", "'\\''", "hello", "'\\''", "'"].join("");
      const conditionCommand = `/loop 90s --until ${quoted}`;
      const conditionFixture = makeHarness({
        state: { loop: null },
        command: (text, _timeout, state) =>
          Effect.sync(() => {
            if (text !== conditionCommand) return "unexpected";
            state.loop = {
              state: "waiting",
              limit: { kind: "duration", durationMs: 90_000, deadlineMs: 1_000_000 },
              condition: { command: "echo 'hello'", until: true },
            };
            return "Loop mode enabled.";
          }),
      });
      const conditioned = yield* conditionFixture.controls.control({
        type: "loopStart",
        limit: { kind: "duration", seconds: 90 },
        condition: { command: " echo 'hello' ", until: true },
      });
      expect(conditioned.loop).toEqual({
        state: "waiting",
        limit: { kind: "duration", durationMs: 90_000, deadlineMs: 1_000_000 },
        condition: { command: "echo 'hello'", until: true },
      });
      expect(conditionFixture.commandRequests[0]?.text).toBe(conditionCommand);

      const whileFixture = makeHarness({
        state: { loop: null },
        command: (text, _timeout, state) =>
          Effect.sync(() => {
            if (text !== "/loop 2 --while 'bun test'") return "unexpected";
            state.loop = {
              state: "waiting",
              limit: { kind: "iterations", initial: 2, remaining: 2 },
              condition: { command: "bun test", until: false },
            };
            return "Loop mode enabled.";
          }),
      });
      yield* whileFixture.controls.control({
        type: "loopStart",
        limit: { kind: "iterations", iterations: 2 },
        condition: { command: "bun test", until: false },
      });

      const invalid = makeHarness({ command: () => Effect.succeed("unexpected") });
      const emptyCommand = yield* failureOf(
        invalid.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 2 },
          condition: { command: "   ", until: true },
        }),
      );
      expect(emptyCommand.detail).toContain("non-empty");
      const multiline = yield* failureOf(
        invalid.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 2 },
          condition: { command: "bun test\necho x", until: true },
        }),
      );
      expect(multiline.detail).toContain("single-line");
      const nul = yield* failureOf(
        invalid.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 2 },
          condition: { command: "bun\0test", until: true },
        }),
      );
      expect(nul.detail).toContain("not supported");
      const zeroCount = yield* failureOf(
        invalid.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 0 },
        }),
      );
      expect(zeroCount.detail).toContain("positive integer");
      const fractional = yield* failureOf(
        invalid.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 1.5 },
        }),
      );
      expect(fractional.detail).toContain("positive integer");
      const zeroDuration = yield* failureOf(
        invalid.controls.control({ type: "loopStart", limit: { kind: "duration", seconds: 0 } }),
      );
      expect(zeroDuration.detail).toContain("positive whole number");
      const hugeDuration = yield* failureOf(
        invalid.controls.control({
          type: "loopStart",
          limit: { kind: "duration", seconds: Number.MAX_SAFE_INTEGER },
        }),
      );
      expect(hugeDuration.detail).toContain("positive whole number");
      expect(invalid.requests).toEqual([]);
      expect(invalid.commandRequests).toEqual([]);

      const unsupported = makeHarness({
        state: {},
        command: () => Effect.succeed("unexpected"),
      });
      const unsupportedFailure = yield* failureOf(
        unsupported.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 1 },
        }),
      );
      expect(unsupportedFailure.detail).toContain("loop controls");
      expect(unsupported.commandRequests).toEqual([]);

      const noCommand = makeHarness({ state: { loop: null } });
      const noCommandFailure = yield* failureOf(
        noCommand.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 1 },
        }),
      );
      expect(noCommandFailure.detail).toContain("native slash controls");

      const unconfirmed = makeHarness({
        state: { loop: null },
        command: () => Effect.succeed("Loop mode enabled."),
      });
      const unconfirmedFailure = yield* failureOf(
        unconfirmed.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 1 },
        }),
      );
      expect(unconfirmedFailure.detail).toContain("did not arm");

      const failing = makeHarness({
        state: { loop: null },
        command: () =>
          Effect.fail(new PiRpcError({ operation: "command", detail: "loop refused" })),
      });
      const commandFailure = yield* failureOf(
        failing.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 1 },
        }),
      );
      expect(commandFailure.detail).toBe("loop refused");
      const timing = makeHarness({
        state: { loop: null },
        command: () => Effect.fail(new PiRpcTimeoutError({ operation: "command", timeoutMs: 50 })),
      });
      yield* timeoutOf(
        timing.controls.control({
          type: "loopStart",
          limit: { kind: "iterations", iterations: 1 },
        }),
      );
    }),
  );

  it.effect("turns loops off idempotently and pauses only empty running loops via abort", () =>
    Effect.gen(function* () {
      const running = {
        state: "running",
        limit: { kind: "iterations", initial: 2, remaining: 2 },
        condition: { command: "bun test", until: false },
      };
      const fixture = makeHarness({
        state: { loop: running },
        command: (text, _timeout, state) =>
          Effect.sync(() => {
            if (text === "/loop off") {
              state.loop = null;
              return "Loop mode disabled.";
            }
            return "unexpected";
          }),
      });
      fixture.controls.observe({
        type: "notice",
        source: "loop",
        level: "info",
        message: "Old loop notice",
      });
      const off = yield* fixture.controls.control({ type: "loopOff" });
      expect(off.loop).toBeNull();
      expect(off.loopNotice).toBeUndefined();
      expect(fixture.commandRequests).toEqual([{ text: "/loop off", timeoutMs: 30_000 }]);

      const idleOff = yield* fixture.controls.control({ type: "loopOff" });
      expect(idleOff.loop).toBeNull();
      expect(fixture.commandRequests).toHaveLength(1);

      const unconfirmedOff = makeHarness({
        state: { loop: running },
        command: () => Effect.succeed("Loop mode disabled."),
      });
      const unconfirmedOffFailure = yield* failureOf(
        unconfirmedOff.controls.control({ type: "loopOff" }),
      );
      expect(unconfirmedOffFailure.detail).toContain("did not turn loop mode off");

      const unsupportedOff = makeHarness({
        state: {},
        command: () => Effect.succeed("unexpected"),
      });
      const unsupportedOffFailure = yield* failureOf(
        unsupportedOff.controls.control({ type: "loopOff" }),
      );
      expect(unsupportedOffFailure.detail).toContain("loop controls");
      expect(unsupportedOff.commandRequests).toEqual([]);

      const failureOff = makeHarness({
        state: { loop: running },
        command: () =>
          Effect.fail(new PiRpcError({ operation: "command", detail: "loop offline" })),
      });
      const failureOffResult = yield* failureOf(failureOff.controls.control({ type: "loopOff" }));
      expect(failureOffResult.detail).toBe("loop offline");
      const timeoutOff = makeHarness({
        state: { loop: running },
        command: () => Effect.fail(new PiRpcTimeoutError({ operation: "command", timeoutMs: 25 })),
      });
      yield* timeoutOf(timeoutOff.controls.control({ type: "loopOff" }));

      const pauseFixture = makeHarness({ state: { loop: running } });
      const paused = yield* pauseFixture.controls.control({ type: "loopPause" });
      expect(paused.loop).toEqual({ ...running, state: "paused" });
      expect(pauseFixture.commandRequests).toEqual([]);
      expect(pauseFixture.requests.map((record) => record.type)).toEqual([
        "get_state",
        "abort",
        "get_state",
      ]);
      expect(pauseFixture.requests.some((record) => record.type === "prompt")).toBe(false);

      const queued = makeHarness({
        state: {
          loop: running,
          queuedMessages: { steering: ["next"], followUp: [], liveSteered: 0 },
        },
      });
      const queuedFailure = yield* failureOf(queued.controls.control({ type: "loopPause" }));
      expect(queuedFailure.detail).toContain("regular Cox stop");
      expect(queued.requests.some((record) => record.type === "abort")).toBe(false);

      const queuedFollowUp = makeHarness({
        state: {
          loop: running,
          queuedMessages: { steering: [], followUp: ["later"], liveSteered: 0 },
        },
      });
      const queuedFollowUpFailure = yield* failureOf(
        queuedFollowUp.controls.control({ type: "loopPause" }),
      );
      expect(queuedFollowUpFailure.detail).toContain("regular Cox stop");

      const missingQueue = makeHarness({
        state: { loop: running, queuedMessages: null },
      });
      const missingQueueFailure = yield* failureOf(
        missingQueue.controls.control({ type: "loopPause" }),
      );
      expect(missingQueueFailure.detail).toContain("did not report its message queue");

      const waiting = makeHarness({ state: { loop: { state: "waiting" } } });
      const waitingFailure = yield* failureOf(waiting.controls.control({ type: "loopPause" }));
      expect(waitingFailure.detail).toContain("waiting for a prompt");

      const alreadyPaused = makeHarness({ state: { loop: { ...running, state: "paused" } } });
      const pausedFailure = yield* failureOf(alreadyPaused.controls.control({ type: "loopPause" }));
      expect(pausedFailure.detail).toContain("already paused");

      const noLoop = makeHarness({ state: { loop: null } });
      const noLoopFailure = yield* failureOf(noLoop.controls.control({ type: "loopPause" }));
      expect(noLoopFailure.detail).toContain("no active loop");

      const unsupported = makeHarness({ state: {} });
      const unsupportedFailure = yield* failureOf(
        unsupported.controls.control({ type: "loopPause" }),
      );
      expect(unsupportedFailure.detail).toContain("loop controls");
      expect(unsupported.requests.some((record) => record.type === "abort")).toBe(false);

      const abortFailure = makeHarness({
        state: { loop: running },
        abortError: new PiRpcError({ operation: "abort", detail: "cannot abort" }),
      });
      const abortError = yield* failureOf(abortFailure.controls.control({ type: "loopPause" }));
      expect(abortError.detail).toBe("cannot abort");

      const abortTimeout = makeHarness({
        state: { loop: running },
        abortError: new PiRpcTimeoutError({ operation: "abort", timeoutMs: 10 }),
      });
      yield* timeoutOf(abortTimeout.controls.control({ type: "loopPause" }));

      const unconfirmedPause = makeHarness({ state: { loop: running }, onAbort: () => undefined });
      const unconfirmedPauseFailure = yield* failureOf(
        unconfirmedPause.controls.control({ type: "loopPause" }),
      );
      expect(unconfirmedPauseFailure.detail).toContain("did not pause");

      const changedPause = makeHarness({
        state: { loop: running },
        onAbort: (state) => {
          state.loop = {
            ...ompRecord(state.loop),
            state: "paused",
            limit: { kind: "iterations", initial: 9, remaining: 9 },
          };
        },
      });
      const changedPauseFailure = yield* failureOf(
        changedPause.controls.control({ type: "loopPause" }),
      );
      expect(changedPauseFailure.detail).toContain("did not pause");

      const noThread = makeHarness({ state: { loop: running }, noThread: true });
      const noThreadFailure = yield* failureOf(noThread.controls.control({ type: "loopPause" }));
      expect(noThreadFailure.detail).toContain("no longer active");
      expect(noThread.requests).toEqual([]);
    }),
  );

  it.effect("confirms loop actions from loop updates racing post-action refreshes", () =>
    Effect.gen(function* () {
      const waiting = {
        state: "waiting",
        limit: { kind: "iterations", initial: 1, remaining: 1 },
      };
      let startReads = 0;
      const start = makeHarness({
        state: { loop: null },
        command: () => Effect.succeed("Loop mode enabled."),
        onGetState: (_state, observe) => {
          startReads++;
          if (startReads === 2) observe({ type: "loop_updated", loop: waiting });
        },
      });
      const armed = yield* start.controls.control({
        type: "loopStart",
        limit: { kind: "iterations", iterations: 1 },
      });
      expect(armed.loop).toEqual(waiting);

      const running = {
        state: "running",
        limit: { kind: "iterations", initial: 2, remaining: 2 },
      };
      const paused = { ...running, state: "paused" };
      let pauseReads = 0;
      const pause = makeHarness({
        state: { loop: running },
        onAbort: () => undefined,
        onGetState: (_state, observe) => {
          pauseReads++;
          if (pauseReads === 2) observe({ type: "loop_updated", loop: paused });
        },
      });
      const pausedLoop = yield* pause.controls.control({ type: "loopPause" });
      expect(pausedLoop.loop).toEqual(paused);
    }),
  );

  it.effect("adjusts live goal budgets only for the same active or budget-limited goal", () =>
    Effect.gen(function* () {
      const original = activeGoal({ tokenBudget: 100 });
      const fixture = makeHarness({
        state: { goal: goalState(original), loop: null },
        command: (text, _timeout, state) =>
          Effect.sync(() => {
            if (text === "/goal budget 200") {
              state.goal = goalState(activeGoal({ tokenBudget: 200 }));
              return "Goal budget set to 200.";
            }
            if (text === "/goal budget off") {
              state.goal = goalState(activeGoal());
              return "Goal budget cleared.";
            }
            return "unexpected";
          }),
      });
      const set = yield* fixture.controls.control({
        type: "goalBudget",
        expectedId: "goal-1",
        tokenBudget: 200,
      });
      expect(set.goal?.tokenBudget).toBe(200);
      const cleared = yield* fixture.controls.control({
        type: "goalBudget",
        expectedId: "goal-1",
        tokenBudget: null,
      });
      expect(cleared.goal?.tokenBudget).toBeUndefined();
      expect("tokenBudget" in (cleared.goal ?? {})).toBe(false);
      expect(fixture.commandRequests.map((request) => request.text)).toEqual([
        "/goal budget 200",
        "/goal budget off",
      ]);

      const limited = makeHarness({
        state: {
          goal: goalState(
            activeGoal({ tokenBudget: 50, tokensUsed: 60, status: "budget-limited" }),
          ),
          loop: null,
        },
        command: (_text, _timeout, state) =>
          Effect.sync(() => {
            state.goal = goalState(activeGoal({ tokenBudget: 200, tokensUsed: 60 }));
            return "Goal budget set to 200.";
          }),
      });
      const reactivated = yield* limited.controls.control({
        type: "goalBudget",
        expectedId: "goal-1",
        tokenBudget: 200,
      });
      expect(reactivated.goal?.status).toBe("active");
      expect(reactivated.goal?.tokenBudget).toBe(200);

      const stale = yield* failureOf(
        fixture.controls.control({ type: "goalBudget", expectedId: "goal-2", tokenBudget: 200 }),
      );
      expect(stale.detail).toContain("goal changed");
      expect(fixture.commandRequests).toHaveLength(2);

      const paused = makeHarness({
        state: { goal: goalState(activeGoal({ status: "paused", tokenBudget: 100 })), loop: null },
        command: () => Effect.succeed("unexpected"),
      });
      const pausedFailure = yield* failureOf(
        paused.controls.control({ type: "goalBudget", expectedId: "goal-1", tokenBudget: 200 }),
      );
      expect(pausedFailure.detail).toContain("Resume the goal");
      expect(paused.commandRequests).toEqual([]);

      const complete = makeHarness({
        state: {
          goal: goalState(activeGoal({ status: "complete", tokenBudget: 100 })),
          loop: null,
        },
        command: () => Effect.succeed("unexpected"),
      });
      const completeFailure = yield* failureOf(
        complete.controls.control({ type: "goalBudget", expectedId: "goal-1", tokenBudget: 200 }),
      );
      expect(completeFailure.detail).toContain("already complete");

      const noGoal = makeHarness({ state: { goal: null, loop: null } });
      const noGoalFailure = yield* failureOf(
        noGoal.controls.control({ type: "goalBudget", expectedId: "goal-1", tokenBudget: 200 }),
      );
      expect(noGoalFailure.detail).toContain("no goal");

      const invalidBudget = makeHarness({ state: { goal: goalState(original), loop: null } });
      const invalidFailure = yield* failureOf(
        invalidBudget.controls.control({
          type: "goalBudget",
          expectedId: "goal-1",
          tokenBudget: 0,
        }),
      );
      expect(invalidFailure.detail).toContain("positive integer");
      expect(invalidBudget.requests).toEqual([]);

      const unsupportedGoals = makeHarness({
        state: { goal: goalState(original), loop: null },
        command: () => Effect.succeed("unexpected"),
      });
      delete unsupportedGoals.state.goal;
      const unsupportedGoalsFailure = yield* failureOf(
        unsupportedGoals.controls.control({
          type: "goalBudget",
          expectedId: "goal-1",
          tokenBudget: 200,
        }),
      );
      expect(unsupportedGoalsFailure.detail).toContain("support goals");

      const unsupportedSlash = makeHarness({
        state: { goal: goalState(original) },
        command: () => Effect.succeed("unexpected"),
      });
      const unsupportedSlashFailure = yield* failureOf(
        unsupportedSlash.controls.control({
          type: "goalBudget",
          expectedId: "goal-1",
          tokenBudget: 200,
        }),
      );
      expect(unsupportedSlashFailure.detail).toContain("native slash controls");
      expect(unsupportedSlash.commandRequests).toEqual([]);

      const unconfirmed = makeHarness({
        state: { goal: goalState(original), loop: null },
        command: () => Effect.succeed("Goal budget set to 200."),
      });
      const unconfirmedFailure = yield* failureOf(
        unconfirmed.controls.control({
          type: "goalBudget",
          expectedId: "goal-1",
          tokenBudget: 200,
        }),
      );
      expect(unconfirmedFailure.detail).toContain("did not apply the goal budget");

      const changedId = makeHarness({
        state: { goal: goalState(original), loop: null },
        command: (_text, _timeout, state) =>
          Effect.sync(() => {
            state.goal = goalState(activeGoal({ id: "goal-2", tokenBudget: 200 }));
            return "Goal budget set to 200.";
          }),
      });
      const changedIdFailure = yield* failureOf(
        changedId.controls.control({ type: "goalBudget", expectedId: "goal-1", tokenBudget: 200 }),
      );
      expect(changedIdFailure.detail).toContain("goal changed");

      const failing = makeHarness({
        state: { goal: goalState(original), loop: null },
        command: () =>
          Effect.fail(new PiRpcError({ operation: "command", detail: "budget refused" })),
      });
      const failure = yield* failureOf(
        failing.controls.control({ type: "goalBudget", expectedId: "goal-1", tokenBudget: 200 }),
      );
      expect(failure.detail).toBe("budget refused");
      const timing = makeHarness({
        state: { goal: goalState(original), loop: null },
        command: () => Effect.fail(new PiRpcTimeoutError({ operation: "command", timeoutMs: 30 })),
      });
      yield* timeoutOf(
        timing.controls.control({ type: "goalBudget", expectedId: "goal-1", tokenBudget: 200 }),
      );

      const noThread = makeHarness({
        state: { goal: goalState(original), loop: null },
        command: () => Effect.succeed("unexpected"),
        noThread: true,
      });
      const noThreadFailure = yield* failureOf(
        noThread.controls.control({ type: "goalBudget", expectedId: "goal-1", tokenBudget: 200 }),
      );
      expect(noThreadFailure.detail).toContain("no longer active");
      expect(noThread.requests).toEqual([]);
      expect(noThread.commandRequests).toEqual([]);
    }),
  );

  it.effect("binds text-tools controls to the advertised command and current model", () =>
    Effect.gen(function* () {
      const modelState = { loop: null, model: { provider: "provider", id: "model" } };
      const fixture = makeHarness({
        state: modelState,
        command: (text) =>
          Effect.succeed(
            text === "/text-tools status"
              ? "Text tools are disabled for provider/model."
              : "Text tools are enabled for provider/model.",
          ),
      });
      const inspected = yield* fixture.controls.control({ type: "inspect" });
      expect(inspected.textToolsModel).toBe("provider/model");
      expect(inspected.textToolsStatus).toBeUndefined();
      expect(fixture.requests.map((record) => record.type)).toEqual([
        "get_state",
        "get_available_commands",
      ]);
      const status = yield* fixture.controls.control({
        type: "textTools",
        op: "status",
        expectedModel: "provider/model",
      });
      expect(status.textToolsModel).toBe("provider/model");
      expect(status.textToolsStatus).toBe("Text tools are disabled for provider/model.");
      const enabled = yield* fixture.controls.control({
        type: "textTools",
        op: "on",
        expectedModel: "provider/model",
      });
      expect(enabled.textToolsStatus).toBe("Text tools are enabled for provider/model.");
      expect(fixture.commandRequests.map((request) => request.text)).toEqual([
        "/text-tools status",
        "/text-tools on",
      ]);
      const reinspected = yield* fixture.controls.control({ type: "inspect" });
      expect(reinspected.textToolsStatus).toBe("Text tools are enabled for provider/model.");
      expect(reinspected.textToolsModel).toBe("provider/model");
      expect(
        fixture.requests.filter((record) => record.type === "get_available_commands").length,
      ).toBe(1);
      fixture.controls.reset();
      const afterReset = yield* fixture.controls.control({ type: "inspect" });
      expect(afterReset.textToolsStatus).toBeUndefined();
      expect(afterReset.textToolsModel).toBe("provider/model");
      expect(
        fixture.requests.filter((record) => record.type === "get_available_commands").length,
      ).toBe(1);

      const off = yield* fixture.controls.control({
        type: "textTools",
        op: "off",
        expectedModel: "provider/model",
      });
      expect(off.textToolsStatus).toBe("Text tools are enabled for provider/model.");
      const resetOp = yield* fixture.controls.control({
        type: "textTools",
        op: "reset",
        expectedModel: "provider/model",
      });
      expect(resetOp.textToolsStatus).toBe("Text tools are enabled for provider/model.");
      expect(fixture.commandRequests.map((request) => request.text)).toEqual([
        "/text-tools status",
        "/text-tools on",
        "/text-tools off",
        "/text-tools reset",
      ]);

      const stale = makeHarness({
        state: modelState,
        command: () => Effect.succeed("unexpected"),
      });
      const staleFailure = yield* failureOf(
        stale.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/other",
        }),
      );
      expect(staleFailure.detail).toContain("model changed");
      expect(stale.commandRequests).toEqual([]);
      expect(stale.requests.some((record) => record.type === "get_available_commands")).toBe(false);

      const noModel = makeHarness({
        state: { loop: null },
        command: () => Effect.succeed("unexpected"),
      });
      const noModelFailure = yield* failureOf(
        noModel.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );
      expect(noModelFailure.detail).toContain("No model is selected");
      expect(noModel.requests.some((record) => record.type === "get_available_commands")).toBe(
        false,
      );

      const oldVersion = makeHarness({
        state: { model: { provider: "provider", id: "model" } },
        command: () => Effect.succeed("unexpected"),
      });
      const oldInspected = yield* oldVersion.controls.control({ type: "inspect" });
      expect(oldInspected.textToolsModel).toBeUndefined();
      expect("loop" in oldInspected).toBe(false);
      expect(oldVersion.requests.map((record) => record.type)).toEqual(["get_state"]);

      const catalogDown = makeHarness({
        state: modelState,
        commandsError: new PiRpcTimeoutError({
          operation: "get_available_commands",
          timeoutMs: 50,
        }),
        command: () => Effect.succeed("unexpected"),
      });
      const catalogDownInspected = yield* catalogDown.controls.control({ type: "inspect" });
      expect(catalogDownInspected.textToolsModel).toBeUndefined();
      expect(catalogDownInspected.textToolsStatus).toBeUndefined();
      expect(catalogDown.requests.map((record) => record.type)).toEqual([
        "get_state",
        "get_available_commands",
      ]);

      const noTextTools = makeHarness({
        state: modelState,
        commandsResult: { commands: [{ name: "goal", source: "builtin" }] },
        command: () => Effect.succeed("unexpected"),
      });
      const noTextToolsInspected = yield* noTextTools.controls.control({ type: "inspect" });
      expect(noTextToolsInspected.textToolsModel).toBeUndefined();

      const invalidModel = makeHarness({
        state: { loop: null, model: { provider: "", id: "model" } },
      });
      const invalidModelFailure = yield* failureOf(
        invalidModel.controls.control({ type: "inspect" }),
      );
      expect(invalidModelFailure.detail).toContain("invalid model state");

      const invalidExpected = makeHarness({ state: modelState });
      const invalidExpectedFailure = yield* failureOf(
        invalidExpected.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "   ",
        }),
      );
      expect(invalidExpectedFailure.detail).toContain("expected model is invalid");
      expect(invalidExpected.requests).toEqual([]);

      const unadvertised = makeHarness({
        state: modelState,
        commandsResult: { commands: [{ name: "goal", source: "builtin" }] },
        command: () => Effect.succeed("unexpected"),
      });
      const unadvertisedFailure = yield* failureOf(
        unadvertised.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );
      expect(unadvertisedFailure.detail).toContain("does not advertise");
      const unadvertisedAgain = yield* failureOf(
        unadvertised.controls.control({
          type: "textTools",
          op: "on",
          expectedModel: "provider/model",
        }),
      );
      expect(unadvertisedAgain.detail).toContain("does not advertise");
      expect(
        unadvertised.requests.filter((record) => record.type === "get_available_commands").length,
      ).toBe(1);
      expect(unadvertised.commandRequests).toEqual([]);

      const invalidCatalog = makeHarness({
        state: modelState,
        commandsResult: { commands: "broken" },
        command: () => Effect.succeed("unexpected"),
      });
      const invalidCatalogFailure = yield* failureOf(
        invalidCatalog.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );
      expect(invalidCatalogFailure.detail).toContain("invalid command catalog");
      expect(invalidCatalog.commandRequests).toEqual([]);

      const catalogError = makeHarness({
        state: modelState,
        commandsError: new PiRpcError({
          operation: "get_available_commands",
          detail: "catalog offline",
        }),
        command: () => Effect.succeed("unexpected"),
      });
      const catalogFailure = yield* failureOf(
        catalogError.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );
      expect(catalogFailure.detail).toBe("catalog offline");
      const catalogTimeout = makeHarness({
        state: modelState,
        commandsError: new PiRpcTimeoutError({
          operation: "get_available_commands",
          timeoutMs: 40,
        }),
        command: () => Effect.succeed("unexpected"),
      });
      yield* timeoutOf(
        catalogTimeout.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );

      const unsupportedSlash = makeHarness({
        state: { model: { provider: "provider", id: "model" } },
        command: () => Effect.succeed("unexpected"),
      });
      const unsupportedSlashFailure = yield* failureOf(
        unsupportedSlash.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );
      expect(unsupportedSlashFailure.detail).toContain("native slash controls");

      const noCommand = makeHarness({ state: modelState });
      const noCommandFailure = yield* failureOf(
        noCommand.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );
      expect(noCommandFailure.detail).toContain("native slash controls");
      expect(noCommand.requests.some((record) => record.type === "get_available_commands")).toBe(
        false,
      );

      const emptyReply = makeHarness({
        state: modelState,
        command: () => Effect.succeed("   "),
      });
      const emptyReplyFailure = yield* failureOf(
        emptyReply.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );
      expect(emptyReplyFailure.detail).toContain("did not return a text-tools status");

      const mutating = makeHarness({
        state: modelState,
        command: (_text, _timeout, state) =>
          Effect.sync(() => {
            state.model = { provider: "provider", id: "other" };
            return "Text tools are enabled.";
          }),
      });
      const mutatingFailure = yield* failureOf(
        mutating.controls.control({
          type: "textTools",
          op: "on",
          expectedModel: "provider/model",
        }),
      );
      expect(mutatingFailure.detail).toContain("model changed");

      const refused = makeHarness({
        state: modelState,
        command: () =>
          Effect.fail(
            new PiRpcError({
              operation: "text-tools",
              detail: "text tools are unavailable for this model",
            }),
          ),
      });
      const refusal = yield* failureOf(
        refused.controls.control({
          type: "textTools",
          op: "on",
          expectedModel: "provider/model",
        }),
      );
      expect(refusal.detail).toContain("unavailable");
      const timing = makeHarness({
        state: modelState,
        command: () =>
          Effect.fail(new PiRpcTimeoutError({ operation: "text-tools", timeoutMs: 20 })),
      });
      yield* timeoutOf(
        timing.controls.control({
          type: "textTools",
          op: "on",
          expectedModel: "provider/model",
        }),
      );

      const noThread = makeHarness({
        state: modelState,
        command: () => Effect.succeed("unexpected"),
        noThread: true,
      });
      const noThreadFailure = yield* failureOf(
        noThread.controls.control({
          type: "textTools",
          op: "status",
          expectedModel: "provider/model",
        }),
      );
      expect(noThreadFailure.detail).toContain("no longer active");
      expect(noThread.requests).toEqual([]);
      expect(noThread.commandRequests).toEqual([]);
    }),
  );

  it.effect("reads and edits local memory only when native local memory is active", () =>
    Effect.gen(function* () {
      const memoryStatus = {
        backend: "local",
        active: true,
        writable: true,
        searchable: false,
        message: "Local memory is active.",
      };
      const snapshot = {
        revision: "rev-1",
        lessons: ["First lesson"],
        summary: "Summary",
      };
      const edited = { revision: "rev-2", lessons: ["Edited lesson"], summary: "Summary" };
      const cleared = { revision: "rev-3", lessons: [], summary: "Summary" };
      const fixture = makeHarness({
        state: { loop: null },
        memory: () => memoryStatus,
        localMemory: (action) =>
          Effect.succeed(
            action.type === "localMemoryRead"
              ? snapshot
              : action.content === null
                ? cleared
                : edited,
          ),
      });
      const read = yield* fixture.controls.control({ type: "localMemoryRead" });
      expect(read.localMemory).toEqual(snapshot);
      expect(read.memory).toEqual(memoryStatus);
      expect(fixture.extensionRequests).toEqual([
        { nativeThreadId: "/session-1", action: { type: "memoryStatus" } },
      ]);
      expect(fixture.localMemoryRequests).toEqual([{ type: "localMemoryRead" }]);
      expect(fixture.requests.every((record) => record.type === "get_state")).toBe(true);
      const edit = yield* fixture.controls.control({
        type: "localMemoryEdit",
        revision: "rev-1",
        index: 0,
        content: "Edited lesson",
      });
      expect(edit.localMemory).toEqual(edited);
      expect(fixture.localMemoryRequests.at(-1)).toEqual({
        type: "localMemoryEdit",
        revision: "rev-1",
        index: 0,
        content: "Edited lesson",
      });
      const remove = yield* fixture.controls.control({
        type: "localMemoryEdit",
        revision: "rev-2",
        index: 0,
        content: null,
      });
      expect(remove.localMemory).toEqual(cleared);

      const inactive = makeHarness({
        state: { loop: null },
        memory: () => ({ ...memoryStatus, active: false }),
        localMemory: () => Effect.succeed(snapshot),
      });
      const inactiveFailure = yield* failureOf(
        inactive.controls.control({ type: "localMemoryRead" }),
      );
      expect(inactiveFailure.detail).toContain("Memory is not active");
      expect(inactive.localMemoryRequests).toEqual([]);
      expect(inactive.extensionRequests).toHaveLength(1);

      const otherBackend = makeHarness({
        state: { loop: null },
        memory: () => ({ ...memoryStatus, backend: "off" }),
        localMemory: () => Effect.succeed(snapshot),
      });
      const backendFailure = yield* failureOf(
        otherBackend.controls.control({ type: "localMemoryRead" }),
      );
      expect(backendFailure.detail).toContain("off memory backend");
      expect(otherBackend.localMemoryRequests).toEqual([]);

      const invalidStatus = makeHarness({
        state: { loop: null },
        memory: () => ({ backend: "local" }),
        localMemory: () => Effect.succeed(snapshot),
      });
      const statusFailure = yield* failureOf(
        invalidStatus.controls.control({ type: "localMemoryRead" }),
      );
      expect(statusFailure.detail).toContain("invalid memory status");
      expect(invalidStatus.localMemoryRequests).toEqual([]);

      const extensionError = makeHarness({
        state: { loop: null },
        extensionError: new PiRpcError({ operation: "extension_request", detail: "offline" }),
        localMemory: () => Effect.succeed(snapshot),
      });
      const offlineFailure = yield* failureOf(
        extensionError.controls.control({ type: "localMemoryRead" }),
      );
      expect(offlineFailure.detail).toBe("offline");
      expect(extensionError.localMemoryRequests).toEqual([]);

      const noOption = makeHarness({ state: { loop: null }, memory: () => memoryStatus });
      const noOptionFailure = yield* failureOf(
        noOption.controls.control({ type: "localMemoryRead" }),
      );
      expect(noOptionFailure.detail).toContain("Local memory is not available");
      expect(noOption.requests).toEqual([]);
      expect(noOption.extensionRequests).toEqual([]);

      const noThread = makeHarness({
        state: { loop: null },
        noThread: true,
        memory: () => memoryStatus,
        localMemory: () => Effect.succeed(snapshot),
      });
      const noThreadFailure = yield* failureOf(
        noThread.controls.control({ type: "localMemoryRead" }),
      );
      expect(noThreadFailure.detail).toContain("no longer active");
      expect(noThread.requests).toEqual([]);
      expect(noThread.extensionRequests).toEqual([]);
      expect(noThread.localMemoryRequests).toEqual([]);

      const invalidEdits = makeHarness({
        state: { loop: null },
        memory: () => memoryStatus,
        localMemory: () => Effect.succeed(edited),
      });
      const revisionFailure = yield* failureOf(
        invalidEdits.controls.control({
          type: "localMemoryEdit",
          revision: "",
          index: 0,
          content: "Edited lesson",
        }),
      );
      expect(revisionFailure.detail).toContain("revision is invalid");
      const negativeIndex = yield* failureOf(
        invalidEdits.controls.control({
          type: "localMemoryEdit",
          revision: "rev-1",
          index: -1,
          content: "Edited lesson",
        }),
      );
      expect(negativeIndex.detail).toContain("index is invalid");
      const fractionalIndex = yield* failureOf(
        invalidEdits.controls.control({
          type: "localMemoryEdit",
          revision: "rev-1",
          index: 1.5,
          content: "Edited lesson",
        }),
      );
      expect(fractionalIndex.detail).toContain("index is invalid");
      const emptyContent = yield* failureOf(
        invalidEdits.controls.control({
          type: "localMemoryEdit",
          revision: "rev-1",
          index: 0,
          content: "   ",
        }),
      );
      expect(emptyContent.detail).toContain("content must be non-empty");
      expect(invalidEdits.requests).toEqual([]);
      expect(invalidEdits.extensionRequests).toEqual([]);
      expect(invalidEdits.localMemoryRequests).toEqual([]);

      const localFailure = makeHarness({
        state: { loop: null },
        memory: () => memoryStatus,
        localMemory: () =>
          Effect.fail(
            new PiRpcError({
              operation: "local-memory",
              detail: "Local memory changed since it was loaded. Reload and try again.",
            }),
          ),
      });
      const staleFailure = yield* failureOf(
        localFailure.controls.control({
          type: "localMemoryEdit",
          revision: "rev-1",
          index: 0,
          content: "Edited lesson",
        }),
      );
      expect(staleFailure.detail).toContain("changed since it was loaded");
      expect(localFailure.extensionRequests).toHaveLength(1);
      expect(localFailure.localMemoryRequests).toHaveLength(1);
    }),
  );
});
