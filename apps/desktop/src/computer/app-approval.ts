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
  signal?: AbortSignal;
};

export type ComputerAppGrant = {
  app: string;
  pid: number;
  processStart: number;
};

export type ComputerAppApprovalError = {
  code: "timeout" | "cancelled";
  message: string;
};

type PendingApproval = {
  state: "pending" | "granted" | "denied";
  promise: Promise<boolean>;
  app: string;
  pid: number;
  processStart: number;
  aborted: boolean;
  revoked: boolean;
};

type ThreadApprovals = {
  entries: Map<string, PendingApproval>;
  processRevisions: Map<string, number>;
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

function awaitApproval(
  promise: Promise<boolean>,
  signal: AbortSignal | undefined,
  onAbort?: () => void,
): Promise<boolean> {
  if (!signal) return promise;
  if (signal.aborted) {
    onAbort?.();
    return Promise.reject(abortReason(signal));
  }
  const { promise: guarded, resolve, reject } = Promise.withResolvers<boolean>();
  const abort = () => {
    onAbort?.();
    reject(abortReason(signal));
  };
  signal.addEventListener("abort", abort, { once: true });
  promise.then(
    (value) => {
      signal.removeEventListener("abort", abort);
      resolve(value);
    },
    (error: unknown) => {
      signal.removeEventListener("abort", abort);
      reject(error);
    },
  );
  return guarded;
}

/** Grants are in memory, tied to a conversation and an exact app process lifetime. */
export function createComputerAppApprovals(
  confirm: (target: ComputerAppTarget) => Promise<boolean>,
) {
  const grants = new Map<string, ThreadApprovals>();
  return {
    authorize(target: ComputerAppTarget) {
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
        thread = { entries: new Map(), processRevisions: new Map() };
        grants.set(target.threadId, thread);
      }
      const threadRef = thread;
      const key = JSON.stringify([target.app, target.pid, target.processStart]);
      if (!target.resumeWorkflow) {
        const existing = threadRef.entries.get(key);
        if (existing) {
          if (existing.state !== "pending") return existing.promise;
          return awaitApproval(existing.promise, signal);
        }
      }
      const processKey = JSON.stringify([target.pid, target.processStart]);
      const revision = threadRef.processRevisions.get(processKey) ?? 0;
      let pending!: PendingApproval;
      const promise = Promise.resolve()
        .then(() => confirm(target))
        .then(
          (allowed) => {
            const threadValid =
              grants.get(target.threadId) === threadRef &&
              (threadRef.processRevisions.get(processKey) ?? 0) === revision;
            if (!threadValid || pending.revoked) return false;
            if (!target.resumeWorkflow && threadRef.entries.get(key) !== pending) {
              return pending.aborted ? Boolean(allowed) : false;
            }
            if (allowed) pending.state = "granted";
            else pending.state = "denied";
            return Boolean(allowed);
          },
          (error: unknown) => {
            pending.revoked = true;
            if (!target.resumeWorkflow && threadRef.entries.get(key) === pending)
              threadRef.entries.delete(key);
            throw error;
          },
        );
      pending = {
        state: "pending",
        promise,
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        aborted: false,
        revoked: false,
      };
      if (!target.resumeWorkflow) threadRef.entries.set(key, pending);
      return awaitApproval(promise, signal, () => {
        pending.aborted = true;
        if (!target.resumeWorkflow && threadRef.entries.get(key) === pending)
          threadRef.entries.delete(key);
      });
    },
    revoke(threadId?: string) {
      if (threadId === undefined) grants.clear();
      else grants.delete(threadId);
    },
    revokeApp(threadId: string, pid: number, processStart: number) {
      const thread = grants.get(threadId);
      if (!thread) return;
      for (const [key, entry] of thread.entries) {
        if (entry.pid === pid && entry.processStart === processStart) {
          entry.revoked = true;
          thread.entries.delete(key);
        }
      }
      const processKey = JSON.stringify([pid, processStart]);
      thread.processRevisions.set(processKey, (thread.processRevisions.get(processKey) ?? 0) + 1);
    },
    list(threadId?: string): ComputerAppGrant[] {
      const collect = (thread: ThreadApprovals): ComputerAppGrant[] =>
        [...thread.entries.values()]
          .filter((entry) => entry.state === "granted")
          .map(({ app, pid, processStart }) => ({ app, pid, processStart }));
      if (threadId !== undefined) {
        const thread = grants.get(threadId);
        return thread ? collect(thread) : [];
      }
      return [...grants.values()].flatMap(collect);
    },
  };
}
