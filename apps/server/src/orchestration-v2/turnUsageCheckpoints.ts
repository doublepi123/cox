import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Equal from "effect/Equal";

type TurnUpdate = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { type: "provider_turn.updated" }
>;
const CHECKPOINT_MS = 10_000;

export function makeTurnUsageCheckpoints() {
  let previous: TurnUpdate["providerTurn"] | undefined;
  let pending: TurnUpdate | undefined;
  let deadline = Infinity;
  const finish = () => {
    const flush = pending;
    pending = undefined;
    previous = undefined;
    deadline = Infinity;
    return flush;
  };
  return {
    dueAt: () => (pending ? deadline : Infinity),
    takeDue(now: number) {
      if (!pending || now < deadline) return;
      const flush = pending;
      pending = undefined;
      deadline = now + CHECKPOINT_MS;
      return flush;
    },
    finish,
    offer(event: TurnUpdate, now: number, immediate: boolean) {
      const turn = event.providerTurn;
      if (
        !immediate &&
        turn.status === "running" &&
        turn.tokenUsage &&
        previous?.tokenUsage &&
        now < deadline &&
        Equal.equals(
          {
            ...turn,
            tokenUsage: previous.tokenUsage,
            // A weak ref can move with every reply. It waits with the counters.
            ...(turn.nativeTurnRef?.strength === "weak"
              ? { nativeTurnRef: previous.nativeTurnRef }
              : {}),
          },
          previous,
        )
      ) {
        pending = event;
        return { hold: true };
      }
      const flush = turn.id !== pending?.providerTurn.id || !turn.tokenUsage ? pending : undefined;
      pending = undefined;
      previous = turn;
      deadline = now + CHECKPOINT_MS;
      return { flush, hold: false };
    },
  };
}
