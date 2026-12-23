import type { ClientConnectionLossReport } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";

export type ConnectionLossTraceAttributes = Readonly<Record<string, string | number>>;

export function connectionLossTraceAttributes(
  input: ClientConnectionLossReport,
): ConnectionLossTraceAttributes {
  const { probe } = input;
  return {
    "connection.loss.reason": input.reason,
    "connection.loss.detail": input.detail,
    "connection.loss.recovery": input.recovery,
    "connection.loss.network": input.network,
    "connection.loss.connected_ms": input.connectedMs,
    "connection.loss.last_inbound_age_ms": input.lastInboundAgeMs,
    "connection.loss.lost_at": DateTime.formatIso(input.lostAt),
    ...(input.retransmissionTimeoutMs === undefined
      ? {}
      : { "connection.loss.rto_ms": input.retransmissionTimeoutMs }),
    ...(probe === undefined
      ? {}
      : {
          "connection.loss.probe_trigger": probe.trigger,
          "connection.loss.probe_timeout_ms": probe.timeoutMs,
          "connection.loss.probe_elapsed_ms": probe.elapsedMs,
          "connection.loss.replacement": probe.replacement,
        }),
  };
}

export interface SocketCloseSummary {
  readonly initiator: "peer" | "server" | "error";
  readonly code?: number;
  readonly reason?: string;
  readonly connectedMs: number;
  readonly lastInboundAgeMs: number;
  readonly inboundBatches: number;
}

export function withSocketCloseTrace(
  socket: Socket.Socket,
  report: (summary: SocketCloseSummary) => Effect.Effect<void>,
): Socket.Socket {
  return Socket.make({
    reader: Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const openedAt = clock.currentTimeMillisUnsafe();
      let lastInboundAt = openedAt;
      let inboundBatches = 0;
      let failure: Socket.SocketErrorReason | undefined;
      const reader = yield* socket.reader;
      yield* Effect.addFinalizer(() =>
        Effect.suspend(() => {
          const now = clock.currentTimeMillisUnsafe();
          const timing = {
            connectedMs: now - openedAt,
            lastInboundAgeMs: now - lastInboundAt,
            inboundBatches,
          };
          if (failure === undefined) return report({ ...timing, initiator: "server" });
          if (failure._tag === "SocketCloseError") {
            return report({
              ...timing,
              initiator: "peer",
              code: failure.code,
              ...(failure.closeReason ? { reason: failure.closeReason } : {}),
            });
          }
          return report({ ...timing, initiator: "error", reason: failure._tag });
        }),
      );
      return {
        upgrade: reader.upgrade,
        pull: reader.pull.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              inboundBatches += 1;
              lastInboundAt = clock.currentTimeMillisUnsafe();
            }),
          ),
          Effect.tapError((error) =>
            Effect.sync(() => {
              failure ??= error.reason;
            }),
          ),
        ),
      };
    }),
    writer: socket.writer,
  });
}
