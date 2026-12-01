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
};

/** Grants are in memory, tied to a conversation and an exact app process lifetime. */
export function createComputerAppApprovals(
  confirm: (target: ComputerAppTarget) => Promise<boolean>,
) {
  const grants = new Map<string, Map<string, Promise<boolean>>>();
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
      const thread = grants.get(target.threadId) ?? new Map();
      grants.set(target.threadId, thread);
      const key = JSON.stringify([target.app, target.pid, target.processStart]);
      const existing = thread.get(key);
      if (existing && !target.resumeWorkflow) return existing;
      const approval = Promise.resolve()
        .then(() => confirm(target))
        .then(
          (allowed) => allowed && grants.get(target.threadId) === thread,
          () => false,
        );
      if (!target.resumeWorkflow) thread.set(key, approval);
      return approval;
    },
    revoke(threadId?: string) {
      if (threadId === undefined) grants.clear();
      else grants.delete(threadId);
    },
  };
}
