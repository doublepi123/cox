import { describe, expect, it } from "@effect/vitest";
import { PiRpcError, type PiRpcConnection, type PiRpcRecord } from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { OMP_NATIVE_STATUS_PREFIX, readOmpNativeStatus } from "./nativeStatus.ts";

const makeConnection = Effect.fnUntraced(function* (state: PiRpcRecord) {
  const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
  const connection: PiRpcConnection = {
    send: () => Effect.void,
    request: (record) => Effect.succeed(record.type === "get_state" ? { ...state } : {}),
    events,
    exited: Effect.succeed(0),
    terminate: Effect.void,
  };
  return connection;
});

describe("readOmpNativeStatus", () => {
  it.effect("maps 19.8.6 native session state into compact statuses", () =>
    Effect.gen(function* () {
      const connection = yield* makeConnection({
        planModeEnabled: true,
        fastModeSupported: true,
        fastModeEnabled: true,
        fastModeActive: true,
        extendedContextEnabled: true,
        advisorEnabled: true,
        advisors: [
          { name: "reviewer", status: "error", model: { provider: "openai", id: "gpt-5" } },
          { name: "quiet", status: "running" },
        ],
      });
      const statuses = yield* readOmpNativeStatus(connection);
      expect(statuses).toEqual([
        { key: `${OMP_NATIVE_STATUS_PREFIX}plan`, text: "Plan mode" },
        { key: `${OMP_NATIVE_STATUS_PREFIX}fast`, text: "Fast active" },
        { key: `${OMP_NATIVE_STATUS_PREFIX}long-context`, text: "Long context" },
        {
          key: `${OMP_NATIVE_STATUS_PREFIX}advisor:openai%2Fgpt-5:error`,
          text: "Advisor: openai/gpt-5 (error)",
        },
        {
          key: `${OMP_NATIVE_STATUS_PREFIX}advisor:quiet:running`,
          text: "Advisor: quiet",
        },
      ]);
    }),
  );

  it.effect(
    "distinguishes dictation availability, active computer use and an unassigned advisor",
    () =>
      Effect.gen(function* () {
        const connection = yield* makeConnection({
          advisorEnabled: true,
          advisors: [],
          slowModeEnabled: true,
          computerActive: true,
          dictationAvailable: true,
        });
        expect((yield* readOmpNativeStatus(connection)).map(({ text }) => text)).toEqual([
          "Slow mode active",
          "Computer use active",
          "Dictation available",
          "Advisor: no model",
        ]);
      }),
  );

  it.effect("keeps only fields present on 18.20.2 and hides all-off state", () =>
    Effect.gen(function* () {
      const legacy = yield* makeConnection({ fastModeEnabled: true, fastModeActive: true });
      expect(yield* readOmpNativeStatus(legacy)).toEqual([
        { key: `${OMP_NATIVE_STATUS_PREFIX}fast`, text: "Fast active" },
      ]);
      const off = yield* makeConnection({
        planModeEnabled: false,
        fastModeSupported: true,
        fastModeEnabled: false,
        fastModeActive: false,
        extendedContextEnabled: false,
        advisorEnabled: false,
        advisors: [],
      });
      expect(yield* readOmpNativeStatus(off)).toEqual([]);
      const enabledNotActive = yield* makeConnection({
        fastModeEnabled: true,
        fastModeActive: false,
      });
      expect(yield* readOmpNativeStatus(enabledNotActive)).toEqual([]);
    }),
  );
});
