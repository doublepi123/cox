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
  promise: Promise<boolean>;
  app: string;
  pid: number;
  processStart: number;
  access: ComputerAppAccess | null;
  aborted: boolean;
  revoked: boolean;
  write: boolean;
  resume: boolean;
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
          if (existing.state === "pending") return awaitApproval(existing.promise, signal);
          if (existing.state === "denied") return Promise.resolve(false);
          if (existing.access === "observe" && write) return Promise.resolve(false);
          return Promise.resolve(true);
        }
      } else if (existing?.state === "granted" && existing.access === "observe") {
        return Promise.resolve(false);
      }
      const processKey = JSON.stringify([target.pid, target.processStart]);
      const revision = threadRef.processRevisions.get(processKey) ?? 0;
      const generation = threadRef.generation;
      let pending!: PendingApproval;
      const promise = Promise.resolve()
        .then(() => confirm(target))
        .then(
          (decision) => {
            const threadValid =
              grants.get(target.threadId) === threadRef &&
              threadRef.generation === generation &&
              (threadRef.processRevisions.get(processKey) ?? 0) === revision;
            if (!threadValid || pending.revoked) return false;
            const access = decisionAccess(decision);
            if (pending.aborted) {
              if (!access) return false;
              return access !== "observe" || !pending.write;
            }
            if (!access) {
              pending.state = "denied";
              pending.access = null;
              return false;
            }
            if (pending.resume) {
              pending.state = "granted";
              pending.access = access;
              return access !== "observe" || !pending.write;
            }
            if (threadRef.entries.get(key) !== pending) return false;
            if (access === "once") {
              pending.state = "granted";
              pending.access = "once";
              threadRef.entries.delete(key);
              return true;
            }
            pending.state = "granted";
            pending.access = access;
            return access !== "observe" || !pending.write;
          },
          (error: unknown) => {
            pending.revoked = true;
            if (!pending.resume && threadRef.entries.get(key) === pending)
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
        access: null,
        aborted: false,
        revoked: false,
        write,
        resume,
      };
      if (!resume) threadRef.entries.set(key, pending);
      return awaitApproval(promise, signal, () => {
        pending.aborted = true;
        if (!pending.resume && threadRef.entries.get(key) === pending)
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
    restrict(threadId: string, pid: number, processStart: number, access: "observe" | "ask") {
      const thread = grants.get(threadId);
      if (!thread) return;
      for (const [key, entry] of thread.entries) {
        if (entry.pid !== pid || entry.processStart !== processStart) continue;
        if (entry.state === "pending") {
          entry.revoked = true;
          thread.entries.delete(key);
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
          entry.revoked = true;
          thread.entries.delete(key);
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
