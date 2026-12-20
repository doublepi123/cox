import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";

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
