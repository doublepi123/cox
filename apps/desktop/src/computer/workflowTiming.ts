export interface DirectComputerWorkflowTiming {
  readonly elapsedMs: number;
  readonly toolCalls: number;
  readonly toolMs: number;
  readonly userWaitMs: number;
  readonly observedModelRoundtrips: 0;
  readonly verifiedInsertedImages?: number;
}

export function makeWorkflowTiming(now: () => number = () => performance.now()) {
  const started = now();
  let toolCalls = 0;
  let toolMs = 0;
  let userWaitMs = 0;
  const since = (start: number) => Math.max(0, now() - start);
  return {
    async tool<A>(run: () => A | Promise<A>): Promise<A> {
      ++toolCalls;
      const start = now();
      try {
        return await run();
      } finally {
        toolMs += since(start);
      }
    },
    async user<A>(wait: () => A | Promise<A>): Promise<A> {
      const start = now();
      try {
        return await wait();
      } finally {
        userWaitMs += since(start);
      }
    },
    finish(verifiedInsertedImages?: number): DirectComputerWorkflowTiming {
      return {
        elapsedMs: Math.round(since(started)),
        toolCalls,
        toolMs: Math.round(toolMs),
        userWaitMs: Math.round(userWaitMs),
        observedModelRoundtrips: 0,
        ...(verifiedInsertedImages === undefined ? {} : { verifiedInsertedImages }),
      };
    },
  };
}
