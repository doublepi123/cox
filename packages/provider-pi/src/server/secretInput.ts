import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { PiRpcConnection } from "./rpc.ts";

type SecretItem = Extract<OrchestrationV2TurnItem, { readonly type: "secret_request" }>;

export function makePiSecretInputs(options: {
  readonly connection: PiRpcConnection;
  readonly publish: (item: SecretItem) => Effect.Effect<void>;
}) {
  const pending = new Map<
    string,
    {
      readonly item: SecretItem;
      readonly deadline: number;
      sent: boolean;
    }
  >();

  const settle = Effect.fnUntraced(function* (id: string, outcome: unknown) {
    const request = pending.get(id);
    if (request === undefined) return;
    pending.delete(id);
    const now = yield* DateTime.now;
    yield* options.publish({
      ...request.item,
      secretStatus:
        outcome === "answered" ? "saved" : outcome === "cancelled" ? "declined" : "cancelled",
      status: outcome === "answered" || outcome === "cancelled" ? "completed" : "cancelled",
      updatedAt: now,
      completedAt: now,
    });
  });

  const reply = (id: string, value: string | undefined) =>
    options.connection.request(
      {
        type: "extension_ui_response",
        uiRequestId: id,
        answerId: uuidV4Unsafe(),
        secret: true,
        ...(value === undefined ? { cancelled: true } : { value }),
      },
      5_000,
    );

  return {
    open: Effect.fnUntraced(function* (id: string, item: SecretItem, deadline: number) {
      if (pending.has(id)) return false;
      pending.set(id, { item, deadline, sent: false });
      yield* options.publish(item);
      return true;
    }),
    settle,
    cancel: (id: string) => reply(id, undefined).pipe(Effect.ignore),
    closeAll: () =>
      Effect.forEach(pending.keys(), (id) => settle(id, "unavailable"), { discard: true }),
    answer: Effect.fnUntraced(function* (input: {
      readonly threadId: SecretItem["threadId"];
      readonly turnItemId: SecretItem["id"];
      readonly value: string | undefined;
    }) {
      const entry = [...pending].find(
        ([, request]) =>
          request.item.threadId === input.threadId && request.item.id === input.turnItemId,
      );
      if (entry === undefined) return false;
      const [id, request] = entry;
      const now = yield* DateTime.now;
      if (request.sent || DateTime.toEpochMillis(now) >= request.deadline) return false;
      request.sent = true;
      const accepted = yield* reply(id, input.value).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!accepted) yield* settle(id, "unavailable");
      return accepted;
    }),
  };
}
