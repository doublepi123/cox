export type ComputerAppTarget = {
  threadId: string;
  threadTitle: string;
  agent: string;
  windowId: string;
  app: string;
  title: string;
  processStart: number;
  pid: number;
  resumeWorkflow?: true;
  write?: boolean;
  signal?: AbortSignal;
  foreground?: { reason: string; approved: () => void };
};

export type ComputerAppAccess = "observe" | "session" | "once" | "task";

export type ComputerAppDecision = boolean | "observe" | "once" | "task";

export type ComputerAppGrant = {
  app: string;
  pid: number;
  processStart: number;
  access: ComputerAppAccess;
};

export type ComputerAppApprovalError = {
  code: "timeout" | "cancelled";
  message: string;
};

type PendingApproval = {
  state: "pending" | "granted" | "denied";
  app: string;
  pid: number;
  processStart: number;
  key: string;
  thread: ThreadApprovals;
  threadId: string;
  processKey: string;
  generation: number;
  revision: number;
  inEntries: boolean;
  revoked: boolean;
  access: ComputerAppAccess | null;
  waiters: Set<Waiter>;
  controller: AbortController;
};

type Waiter = {
  target: ComputerAppTarget;
  original: boolean;
  write: boolean;
  signal: AbortSignal | undefined;
  foreground: ComputerAppTarget["foreground"];
  settled: boolean;
  resolve: (allowed: boolean) => void;
  reject: (error: unknown) => void;
  detachAbort?: () => void;
};

type ThreadApprovals = {
  entries: Map<string, PendingApproval>;
  processRevisions: Map<string, number>;
  generation: number;
};

function abortReason(signal: AbortSignal): ComputerAppApprovalError {
  const reason: unknown = signal.reason;
  if (typeof reason === "object" && reason !== null && "code" in reason && "message" in reason) {
    const code = reason.code;
    const message = reason.message;
    if ((code === "timeout" || code === "cancelled") && typeof message === "string")
      return { code, message };
  }
  return { code: "cancelled", message: "The app approval request was cancelled." };
}

function decisionAccess(decision: ComputerAppDecision): ComputerAppAccess | null {
  if (decision === true) return "session";
  if (decision === "observe" || decision === "once" || decision === "task") return decision;
  return null;
}

/** Grants are in memory, tied to a conversation and an exact app process lifetime. */
export function createComputerAppApprovals(
  confirm: (target: ComputerAppTarget) => Promise<ComputerAppDecision>,
) {
  const grants = new Map<string, ThreadApprovals>();

  function createWaiter(target: ComputerAppTarget, write: boolean, original: boolean) {
    const { promise, resolve, reject } = Promise.withResolvers<boolean>();
    const waiter: Waiter = {
      target,
      original,
      write,
      signal: target.signal,
      foreground: target.foreground,
      settled: false,
      resolve,
      reject,
    };
    return { waiter, promise };
  }

  function finishWaiter(waiter: Waiter, result: boolean | "retry") {
    if (waiter.settled) return;
    waiter.settled = true;
    waiter.detachAbort?.();
    delete waiter.detachAbort;
    if (result === "retry") {
      authorize(waiter.target).then(waiter.resolve, waiter.reject);
      return;
    }
    waiter.resolve(result);
  }

  function rejectWaiter(waiter: Waiter, error: unknown) {
    if (waiter.settled) return;
    waiter.settled = true;
    waiter.detachAbort?.();
    delete waiter.detachAbort;
    waiter.reject(error);
  }

  function cancelPending(pending: PendingApproval) {
    if (pending.revoked) return;
    pending.revoked = true;
    if (pending.inEntries && pending.thread.entries.get(pending.key) === pending)
      pending.thread.entries.delete(pending.key);
    const waiters = [...pending.waiters];
    pending.waiters.clear();
    for (const waiter of waiters) finishWaiter(waiter, false);
    pending.controller.abort();
  }

  function attachAbort(waiter: Waiter, pending: PendingApproval) {
    const signal = waiter.signal;
    if (!signal) return;
    const onAbort = () => {
      if (waiter.settled) return;
      pending.waiters.delete(waiter);
      rejectWaiter(waiter, abortReason(signal));
      if (pending.waiters.size > 0 || pending.revoked) return;
      pending.revoked = true;
      if (pending.inEntries && pending.thread.entries.get(pending.key) === pending)
        pending.thread.entries.delete(pending.key);
      pending.controller.abort();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    waiter.detachAbort = () => signal.removeEventListener("abort", onAbort);
  }

  function applyDecision(pending: PendingApproval, decision: ComputerAppDecision) {
    const access = decisionAccess(decision);
    const waiters = [...pending.waiters];
    pending.waiters.clear();
    if (!access) {
      pending.state = "denied";
      pending.access = null;
      for (const waiter of waiters) finishWaiter(waiter, false);
      return;
    }
    if (pending.inEntries) {
      if (access === "once") pending.thread.entries.delete(pending.key);
      else {
        pending.state = "granted";
        pending.access = access;
      }
    }
    for (const waiter of waiters) {
      if (access === "once" && !waiter.original) {
        finishWaiter(waiter, "retry");
        continue;
      }
      const allowed = access !== "observe" || !waiter.write;
      if (allowed && waiter.original && access !== "observe" && waiter.foreground)
        waiter.foreground.approved();
      finishWaiter(waiter, allowed);
    }
  }

  function startPrompt(pending: PendingApproval, target: ComputerAppTarget) {
    const threadRef = pending.thread;
    Promise.resolve()
      .then(() => (pending.revoked ? undefined : confirm(target)))
      .then(
        (decision) => {
          if (pending.revoked || decision === undefined) return;
          const threadValid =
            grants.get(pending.threadId) === threadRef &&
            threadRef.generation === pending.generation &&
            (threadRef.processRevisions.get(pending.processKey) ?? 0) === pending.revision;
          if (
            !threadValid ||
            (pending.inEntries && threadRef.entries.get(pending.key) !== pending)
          ) {
            cancelPending(pending);
            return;
          }
          applyDecision(pending, decision);
        },
        (error: unknown) => {
          if (pending.revoked) return;
          pending.revoked = true;
          if (pending.inEntries && threadRef.entries.get(pending.key) === pending)
            threadRef.entries.delete(pending.key);
          const waiters = [...pending.waiters];
          pending.waiters.clear();
          for (const waiter of waiters) rejectWaiter(waiter, error);
        },
      );
  }

  function joinPending(target: ComputerAppTarget, write: boolean, pending: PendingApproval) {
    const { waiter, promise } = createWaiter(target, write, false);
    pending.waiters.add(waiter);
    attachAbort(waiter, pending);
    return promise;
  }

  function startPending(
    target: ComputerAppTarget,
    threadRef: ThreadApprovals,
    key: string,
    write: boolean,
    resume: boolean,
    generation: number,
    revision: number,
    processKey: string,
  ) {
    const { waiter, promise } = createWaiter(target, write, true);
    const controller = new AbortController();
    const pending: PendingApproval = {
      state: "pending",
      app: target.app,
      pid: target.pid,
      processStart: target.processStart,
      key,
      thread: threadRef,
      threadId: target.threadId,
      processKey,
      generation,
      revision,
      inEntries: !resume,
      revoked: false,
      access: null,
      waiters: new Set([waiter]),
      controller,
    };
    if (pending.inEntries) threadRef.entries.set(key, pending);
    attachAbort(waiter, pending);
    startPrompt(pending, { ...target, signal: controller.signal });
    return promise;
  }

  function authorize(target: ComputerAppTarget): Promise<boolean> {
    if (
      !target.threadId ||
      !target.app ||
      !Number.isSafeInteger(target.pid) ||
      target.pid <= 0 ||
      !Number.isFinite(target.processStart) ||
      target.processStart <= 0
    ) {
      return Promise.resolve(false);
    }
    const signal = target.signal;
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    let thread = grants.get(target.threadId);
    if (!thread) {
      thread = { entries: new Map(), processRevisions: new Map(), generation: 0 };
      grants.set(target.threadId, thread);
    }
    const threadRef = thread;
    const key = JSON.stringify([target.app, target.pid, target.processStart]);
    const resume = target.resumeWorkflow === true;
    const write = target.write === true || resume;
    const existing = threadRef.entries.get(key);
    if (!resume) {
      if (existing) {
        if (existing.state === "pending") {
          if (!existing.revoked) return joinPending(target, write, existing);
          threadRef.entries.delete(key);
        } else if (existing.state === "denied") {
          return Promise.resolve(false);
        } else {
          if (existing.access === "observe" && write) return Promise.resolve(false);
          return Promise.resolve(true);
        }
      }
    } else if (existing?.state === "granted" && existing.access === "observe") {
      return Promise.resolve(false);
    }
    const processKey = JSON.stringify([target.pid, target.processStart]);
    const revision = threadRef.processRevisions.get(processKey) ?? 0;
    const generation = threadRef.generation;
    return startPending(target, threadRef, key, write, resume, generation, revision, processKey);
  }

  return {
    authorize,
    revoke(threadId?: string) {
      const cancelThread = (thread: ThreadApprovals) => {
        for (const entry of thread.entries.values())
          if (entry.state === "pending") cancelPending(entry);
      };
      if (threadId === undefined) {
        for (const thread of grants.values()) cancelThread(thread);
        grants.clear();
      } else {
        const thread = grants.get(threadId);
        if (thread) cancelThread(thread);
        grants.delete(threadId);
      }
    },
    revokeApp(threadId: string, pid: number, processStart: number) {
      const thread = grants.get(threadId);
      if (!thread) return;
      for (const [key, entry] of thread.entries) {
        if (entry.pid !== pid || entry.processStart !== processStart) continue;
        if (entry.state === "pending") {
          cancelPending(entry);
          continue;
        }
        entry.revoked = true;
        thread.entries.delete(key);
      }
      const processKey = JSON.stringify([pid, processStart]);
      thread.processRevisions.set(processKey, (thread.processRevisions.get(processKey) ?? 0) + 1);
    },
    restrict(threadId: string, pid: number, processStart: number, access: "observe" | "ask") {
      const thread = grants.get(threadId);
      if (!thread) return;
      for (const [key, entry] of thread.entries) {
        if (entry.pid !== pid || entry.processStart !== processStart) continue;
        if (entry.state === "pending") {
          cancelPending(entry);
          continue;
        }
        if (entry.state === "denied") {
          if (access === "ask") thread.entries.delete(key);
          continue;
        }
        if (access === "ask") {
          thread.entries.delete(key);
          continue;
        }
        entry.access = "observe";
      }
      const processKey = JSON.stringify([pid, processStart]);
      thread.processRevisions.set(processKey, (thread.processRevisions.get(processKey) ?? 0) + 1);
    },
    endTask(threadId: string) {
      const thread = grants.get(threadId);
      if (!thread) return;
      thread.generation += 1;
      for (const [key, entry] of thread.entries) {
        if (entry.state === "pending") {
          cancelPending(entry);
        } else if (entry.state === "granted" && entry.access === "task") {
          thread.entries.delete(key);
        }
      }
    },
    list(threadId?: string): ComputerAppGrant[] {
      const collect = (thread: ThreadApprovals): ComputerAppGrant[] =>
        [...thread.entries.values()]
          .filter((entry) => entry.state === "granted" && entry.access !== null)
          .map(({ app, pid, processStart, access }) => ({
            app,
            pid,
            processStart,
            access: access as ComputerAppAccess,
          }));
      if (threadId !== undefined) {
        const thread = grants.get(threadId);
        return thread ? collect(thread) : [];
      }
      return [...grants.values()].flatMap(collect);
    },
  };
}
