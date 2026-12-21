import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import {
  PiProviderCapabilitiesV2,
  PiRpcError,
  type PiRpcConnection,
  type PiRpcRecord,
} from "@t3tools/provider-pi/server";
import { ompSelectionTransition } from "./sessionOptions.ts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { applyOmpSelectionOptions } from "./fastMode.ts";

const selection = (fastMode?: boolean) => ({
  instanceId: ProviderInstanceId.make("omp"),
  model: "openai/gpt-5",
  ...(fastMode === undefined ? {} : { options: [{ id: "fastMode", value: fastMode }] }),
});

const makeConnection = Effect.fnUntraced(function* (input: {
  readonly state: PiRpcRecord;
  readonly requests: Array<PiRpcRecord>;
  readonly refusal?: string;
  readonly resultOverride?: PiRpcRecord;
  readonly preserveState?: boolean;
}) {
  const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
  const connection: PiRpcConnection = {
    send: () => Effect.void,
    request: (record) =>
      Effect.gen(function* () {
        input.requests.push(record);
        if (record.type === "get_state") return { ...input.state };
        if (
          record.type === "prompt" &&
          typeof record.message === "string" &&
          record.message.startsWith("/advisor ")
        ) {
          if (!input.preserveState) input.state.advisorEnabled = record.message === "/advisor on";
          return input.resultOverride ?? { agentInvoked: false };
        }
        if (record.type === "set_fast_mode") {
          if (input.refusal !== undefined)
            return yield* new PiRpcError({ operation: "set_fast_mode", detail: input.refusal });
          if (input.resultOverride !== undefined) return { ...input.resultOverride };
          if (input.preserveState !== true) input.state.fastModeEnabled = record.enabled === true;
          return { enabled: input.state.fastModeEnabled, active: input.state.fastModeEnabled };
        }
        return {};
      }),
    events,
    exited: Effect.succeed(0),
    terminate: Effect.void,
  };
  return connection;
});

describe("applyOmpSelectionOptions", () => {
  it("reopens for config changes and restoring inherited Advisor, not for live Advisor switches", () => {
    const transition = (id: string, current: string, target: string) =>
      ompSelectionTransition({
        current: { ...selection(), options: [{ id, value: current }] },
        target: { ...selection(), options: [{ id, value: target }] },
        sessionCapabilities: PiProviderCapabilitiesV2,
      }).type;
    expect(transition("ompSessionAdvisor", "on", "off")).toBe("apply_on_next_turn");
    expect(transition("ompSessionAdvisor", "off", "inherit")).toBe("restart_session");
    expect(transition("ompSessionLongContext", "inherit", "on")).toBe("restart_session");
    expect(transition("ompSessionLongContext", "on", "on")).toBe("apply_on_next_turn");
    expect(transition("ompSessionCompaction", "off", "on")).toBe("restart_session");
  });

  it.effect(
    "uses explicit Advisor commands only for a real change, and confirms them before the turn",
    () =>
      Effect.gen(function* () {
        const requests: PiRpcRecord[] = [];
        const connection = yield* makeConnection({ state: { advisorEnabled: false }, requests });
        for (const value of ["on", "on", "off"]) {
          yield* applyOmpSelectionOptions(connection, {
            cwd: null,
            modelSelection: { ...selection(), options: [{ id: "ompSessionAdvisor", value }] },
          });
        }
        expect(requests.map((request) => request.message ?? request.type)).toEqual([
          "get_state",
          "/advisor on",
          "get_state",
          "get_state",
          "get_state",
          "/advisor off",
          "get_state",
        ]);
      }),
  );

  it.effect(
    "does not send a toggle on unsupported or busy sessions, or continue after unconfirmed choices",
    () =>
      Effect.gen(function* () {
        for (const [id, state, prompt] of [
          ["ompSessionAdvisor", {}, false],
          ["ompSessionAdvisor", { advisorEnabled: false, queuedMessageCount: 1 }, false],
          ["ompSessionAdvisor", { advisorEnabled: false }, true],
          ["ompSessionLongContext", { extendedContextEnabled: false }, false],
          ["ompSessionCompaction", { autoCompactionEnabled: false }, false],
        ] as const) {
          const requests: PiRpcRecord[] = [];
          const connection = yield* makeConnection({ state, requests, preserveState: true });
          const error = yield* applyOmpSelectionOptions(connection, {
            cwd: null,
            modelSelection: { ...selection(), options: [{ id, value: "on" }] },
          }).pipe(Effect.flip);
          expect(error._tag).toBe("PiRpcError");
          expect(requests.some((request) => request.type === "prompt")).toBe(prompt);
        }
      }),
  );

  it.effect("distinguishes unset, off, and on without redundant enables", () =>
    Effect.gen(function* () {
      const unsetRequests: Array<PiRpcRecord> = [];
      const unset = yield* makeConnection({
        state: { fastModeEnabled: false },
        requests: unsetRequests,
      });
      expect(
        yield* applyOmpSelectionOptions(unset, { modelSelection: selection(), cwd: null }),
      ).toEqual([]);
      expect(unsetRequests).toEqual([]);

      const onRequests: Array<PiRpcRecord> = [];
      const state: PiRpcRecord = { fastModeEnabled: false, fastModeSupported: true };
      const on = yield* makeConnection({ state, requests: onRequests });
      expect(
        yield* applyOmpSelectionOptions(on, { modelSelection: selection(true), cwd: null }),
      ).toEqual([]);
      expect(onRequests.map((record) => record.type)).toEqual(["get_state", "set_fast_mode"]);
      expect(onRequests[1]?.enabled).toBe(true);
      expect(state.fastModeEnabled).toBe(true);

      const againRequests: Array<PiRpcRecord> = [];
      const again = yield* makeConnection({ state, requests: againRequests });
      expect(
        yield* applyOmpSelectionOptions(again, { modelSelection: selection(true), cwd: null }),
      ).toEqual([]);
      expect(againRequests.map((record) => record.type)).toEqual(["get_state"]);

      const offRequests: Array<PiRpcRecord> = [];
      const off = yield* makeConnection({ state, requests: offRequests });
      expect(
        yield* applyOmpSelectionOptions(off, { modelSelection: selection(false), cwd: null }),
      ).toEqual([]);
      expect(offRequests.map((record) => record.type)).toEqual([
        "get_state",
        "set_fast_mode",
        "get_state",
      ]);
      expect(offRequests[1]?.enabled).toBe(false);
    }),
  );

  it.effect("fails an explicit OFF that cannot be confirmed", () =>
    Effect.gen(function* () {
      const refusalRequests: Array<PiRpcRecord> = [];
      const refused = yield* makeConnection({
        state: { fastModeEnabled: true, fastModeActive: true },
        requests: refusalRequests,
        refusal: "Fast mode is unavailable for the current model.",
      });
      const refusedError = yield* applyOmpSelectionOptions(refused, {
        modelSelection: selection(false),
        cwd: null,
      }).pipe(Effect.flip);
      expect(refusedError._tag === "PiRpcError" ? refusedError.detail : undefined).toContain(
        "unavailable",
      );

      const mismatch = yield* makeConnection({
        state: { fastModeEnabled: true, fastModeActive: true },
        requests: [],
        resultOverride: { enabled: true, active: false },
      });
      const mismatchError = yield* applyOmpSelectionOptions(mismatch, {
        modelSelection: selection(false),
        cwd: null,
      }).pipe(Effect.flip);
      expect(mismatchError._tag === "PiRpcError" ? mismatchError.detail : undefined).toContain(
        "did not disable",
      );

      const stillOn = yield* makeConnection({
        state: { fastModeEnabled: true, fastModeActive: true },
        requests: [],
        resultOverride: { enabled: false, active: false },
        preserveState: true,
      });
      const stillOnError = yield* applyOmpSelectionOptions(stillOn, {
        modelSelection: selection(false),
        cwd: null,
      }).pipe(Effect.flip);
      expect(stillOnError._tag === "PiRpcError" ? stillOnError.detail : undefined).toContain(
        "did not confirm",
      );
    }),
  );

  it.effect("reports unavailable or refused Fast mode as a non-fatal warning", () =>
    Effect.gen(function* () {
      const unsupportedRequests: Array<PiRpcRecord> = [];
      const unsupported = yield* makeConnection({
        state: { fastModeEnabled: false, fastModeSupported: false },
        requests: unsupportedRequests,
      });
      expect(
        yield* applyOmpSelectionOptions(unsupported, {
          modelSelection: selection(true),
          cwd: null,
        }),
      ).toEqual([{ message: "Fast mode is unavailable for the current model.", level: "warning" }]);
      expect(unsupportedRequests.map((record) => record.type)).toEqual(["get_state"]);

      const refusalRequests: Array<PiRpcRecord> = [];
      const refusal = yield* makeConnection({
        state: { fastModeEnabled: false },
        requests: refusalRequests,
        refusal: "Fast mode is unavailable for the current model.",
      });
      expect(
        yield* applyOmpSelectionOptions(refusal, { modelSelection: selection(true), cwd: null }),
      ).toEqual([{ message: "Fast mode is unavailable for the current model.", level: "warning" }]);

      const mismatchRequests: Array<PiRpcRecord> = [];
      const mismatch = yield* makeConnection({
        state: { fastModeEnabled: false },
        requests: mismatchRequests,
        resultOverride: { enabled: false, active: false },
      });
      expect(
        yield* applyOmpSelectionOptions(mismatch, { modelSelection: selection(true), cwd: null }),
      ).toEqual([{ message: "Oh My Pi did not apply the requested Fast mode.", level: "warning" }]);
    }),
  );
});
