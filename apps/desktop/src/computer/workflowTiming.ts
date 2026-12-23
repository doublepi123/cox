export const COMPUTER_EXECUTION_BUDGET_MS = 45_000;

export class ComputerExecutionBudget {
  private usedMs = 0;
  private lastAt: number;
  private pauseDepth = 0;
  private readonly now: () => number;
  readonly limitMs: number;
  constructor(
    now: () => number = () => performance.now(),
    limitMs: number = COMPUTER_EXECUTION_BUDGET_MS,
  ) {
    this.now = now;
    this.limitMs = limitMs;
    this.lastAt = now();
  }
  private tick() {
    const at = this.now();
    if (this.pauseDepth === 0) this.usedMs += Math.max(0, at - this.lastAt);
    this.lastAt = at;
  }
  pause() {
    this.tick();
    this.pauseDepth += 1;
  }
  resume() {
    this.tick();
    this.pauseDepth = Math.max(0, this.pauseDepth - 1);
  }
  elapsedMs() {
    this.tick();
    return this.usedMs;
  }
  remainingMs() {
    return Math.max(0, this.limitMs - this.elapsedMs());
  }
  expired() {
    return this.remainingMs() <= 0;
  }
}

export interface DirectComputerWorkflowTiming {
  readonly elapsedMs: number;
  readonly queueMs: number;
  readonly executionMs: number;
  readonly approvalMs: number;
  readonly idleWaitMs: number;
  readonly toolCalls: number;
  readonly toolMs: number;
  readonly userWaitMs: number;
  readonly observedModelRoundtrips: 0;
  readonly verifiedInsertedImages?: number;
}

export interface ComputerWorkflowTiming {
  startExecution(): void;
  tool<A>(run: () => A | Promise<A>): Promise<A>;
  user<A>(run: () => A | Promise<A>): Promise<A>;
  approval<A>(run: () => A | Promise<A>): Promise<A>;
  idle<A>(run: () => A | Promise<A>): Promise<A>;
  finish(verifiedInsertedImages?: number): DirectComputerWorkflowTiming;
}

export function makeWorkflowTiming(
  now: () => number = () => performance.now(),
): ComputerWorkflowTiming {
  const started = now();
  let queueMs = 0;
  let executionStarted = false;
  let toolCalls = 0;
  let toolMs = 0;
  let userWaitMs = 0;
  let approvalMs = 0;
  let idleWaitMs = 0;
  const since = (start: number) => Math.max(0, now() - start);
  const wait = async <A>(
    kind: "approval" | "idle" | "user",
    run: () => A | Promise<A>,
  ): Promise<A> => {
    const start = now();
    try {
      return await run();
    } finally {
      const elapsed = since(start);
      userWaitMs += elapsed;
      if (kind === "approval") approvalMs += elapsed;
      else if (kind === "idle") idleWaitMs += elapsed;
    }
  };
  return {
    startExecution() {
      if (executionStarted) return;
      executionStarted = true;
      queueMs = since(started);
    },
    async tool<A>(run: () => A | Promise<A>): Promise<A> {
      ++toolCalls;
      const start = now();
      try {
        return await run();
      } finally {
        toolMs += since(start);
      }
    },
    async user<A>(run: () => A | Promise<A>): Promise<A> {
      return wait("user", run);
    },
    async approval<A>(run: () => A | Promise<A>): Promise<A> {
      return wait("approval", run);
    },
    async idle<A>(run: () => A | Promise<A>): Promise<A> {
      return wait("idle", run);
    },
    finish(verifiedInsertedImages?: number): DirectComputerWorkflowTiming {
      const elapsedMs = since(started);
      return {
        elapsedMs: Math.round(elapsedMs),
        queueMs: Math.round(queueMs),
        executionMs: Math.round(Math.max(0, elapsedMs - queueMs - userWaitMs)),
        approvalMs: Math.round(approvalMs),
        idleWaitMs: Math.round(idleWaitMs),
        toolCalls,
        toolMs: Math.round(toolMs),
        userWaitMs: Math.round(userWaitMs),
        observedModelRoundtrips: 0,
        ...(verifiedInsertedImages === undefined ? {} : { verifiedInsertedImages }),
      };
    },
  };
}
