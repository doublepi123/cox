import { assert, describe, it } from "@effect/vitest";
import type { ClientConnectionLossReport } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";

import {
  type SocketCloseSummary,
  connectionLossTraceAttributes,
  withSocketCloseTrace,
} from "./socketCloseTrace.ts";

const socketReading = (
  pulls: ReadonlyArray<Effect.Effect<readonly [string], Socket.SocketError>>,
) => {
  let index = 0;
  return Socket.make({
    reader: Effect.succeed({
      pull: Effect.suspend(() => pulls[Math.min(index++, pulls.length - 1)]!),
      upgrade: () => Effect.void,
    }),
    writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
  });
};

describe("connectionLossTraceAttributes", () => {
  const baseReport: ClientConnectionLossReport = {
    reason: "inbound_silence",
    detail: "no frames received",
    recovery: "reconnected",
    network: "online",
    connectedMs: 12_000,
    lastInboundAgeMs: 3_500,
    lostAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  };

  it("maps legacy reports without probe or rto attributes", () => {
    assert.deepStrictEqual(connectionLossTraceAttributes(baseReport), {
      "connection.loss.reason": "inbound_silence",
      "connection.loss.detail": "no frames received",
      "connection.loss.recovery": "reconnected",
      "connection.loss.network": "online",
      "connection.loss.connected_ms": 12_000,
      "connection.loss.last_inbound_age_ms": 3_500,
      "connection.loss.lost_at": "2026-01-01T00:00:00.000Z",
    });
  });

  it("maps probe and retransmission diagnostics when present", () => {
    assert.deepStrictEqual(
      connectionLossTraceAttributes({
        ...baseReport,
        retransmissionTimeoutMs: 3_000,
        probe: {
          trigger: "network-changed",
          timeoutMs: 3_000,
          elapsedMs: 250,
          replacement: "pending",
        },
      }),
      {
        "connection.loss.reason": "inbound_silence",
        "connection.loss.detail": "no frames received",
        "connection.loss.recovery": "reconnected",
        "connection.loss.network": "online",
        "connection.loss.connected_ms": 12_000,
        "connection.loss.last_inbound_age_ms": 3_500,
        "connection.loss.lost_at": "2026-01-01T00:00:00.000Z",
        "connection.loss.rto_ms": 3_000,
        "connection.loss.probe_trigger": "network-changed",
        "connection.loss.probe_timeout_ms": 3_000,
        "connection.loss.probe_elapsed_ms": 250,
        "connection.loss.replacement": "pending",
      },
    );
  });
});

describe("withSocketCloseTrace", () => {
  it.effect("reports the peer's close code and the silence before it", () =>
    Effect.gen(function* () {
      const summaries: Array<SocketCloseSummary> = [];
      const socket = withSocketCloseTrace(
        socketReading([
          Effect.succeed(["frame"] as const),
          Effect.fail(
            new Socket.SocketError({
              reason: new Socket.SocketCloseError({ code: 1006, closeReason: "abnormal" }),
            }),
          ),
        ]),
        (summary) => Effect.sync(() => void summaries.push(summary)),
      );
      const scope = yield* Scope.make();
      const reader = yield* Scope.provide(socket.reader, scope);
      yield* TestClock.adjust("2 seconds");
      yield* reader.pull;
      yield* TestClock.adjust("3 seconds");
      yield* Effect.exit(reader.pull);
      yield* Scope.close(scope, Exit.void);

      assert.deepStrictEqual(summaries, [
        {
          initiator: "peer",
          code: 1006,
          reason: "abnormal",
          connectedMs: 5_000,
          lastInboundAgeMs: 3_000,
          inboundBatches: 1,
        },
      ]);
    }),
  );

  it.effect("reports a server-side close when the reader ends without a socket error", () =>
    Effect.gen(function* () {
      const summaries: Array<SocketCloseSummary> = [];
      const socket = withSocketCloseTrace(socketReading([Effect.never]), (summary) =>
        Effect.sync(() => void summaries.push(summary)),
      );
      const scope = yield* Scope.make();
      yield* Scope.provide(socket.reader, scope);
      yield* TestClock.adjust("1 second");
      yield* Scope.close(scope, Exit.void);

      assert.deepStrictEqual(summaries, [
        { initiator: "server", connectedMs: 1_000, lastInboundAgeMs: 1_000, inboundBatches: 0 },
      ]);
    }),
  );
});
