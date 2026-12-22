import { describe, expect, it } from "@effect/vitest";
import { PiRpcError, type PiRpcRecord, type PiRpcTimeoutError } from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";
import { makeOmpControls } from "./controls.ts";
import { ompRecord } from "./framing.ts";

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
}) => {
  const requests: PiRpcRecord[] = [];
  const extensionRequests: Array<{ readonly nativeThreadId: string; readonly action: unknown }> =
    [];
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
  const request = (record: PiRpcRecord): Effect.Effect<unknown, PiRpcError> =>
    Effect.gen(function* () {
      requests.push(record);
      switch (record.type) {
        case "get_state":
          return structuredClone(state);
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
  });
  return { controls, requests, extensionRequests, state };
};

const failureOf = (effect: Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(Effect.asVoid(effect));
    expect(failure._tag).toBe("PiRpcError");
    if (failure._tag !== "PiRpcError") throw failure;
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
});
