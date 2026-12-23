export type ComputerSchedulerMode = "read" | "write";

export type ComputerSchedulerRequest = {
  threadId: string;
  mode: ComputerSchedulerMode;
  target?: string | undefined;
};

export type ComputerScheduleTicket = {
  readonly promise: Promise<() => void>;
  cancel(error: unknown): void;
};

type Task = {
  threadId: string;
  mode: ComputerSchedulerMode;
  target: string | undefined;
  state: "pending" | "running" | "done";
  settled: boolean;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
};

type Lock = {
  readers: Set<Task>;
  writer?: Task;
};

export class ComputerScheduler {
  private readonly queues = new Map<string, Task[]>();
  private readonly active = new Map<string, Task>();
  private readonly locks = new Map<string, Lock>();

  threadIds(): string[] {
    return [...new Set([...this.queues.keys(), ...this.active.keys()])];
  }

  acquire(request: ComputerSchedulerRequest): ComputerScheduleTicket {
    const { promise, resolve, reject } = Promise.withResolvers<() => void>();
    const task: Task = {
      threadId: request.threadId,
      mode: request.mode,
      target: request.target,
      state: "pending",
      settled: false,
      resolve,
      reject,
    };
    const queue = this.queues.get(request.threadId);
    if (queue) queue.push(task);
    else this.queues.set(request.threadId, [task]);
    this.pump(request.threadId);
    return {
      promise,
      cancel: (error) => {
        if (task.state !== "pending" || task.settled) return;
        task.settled = true;
        task.state = "done";
        this.removePending(task);
        reject(error);
        this.pump(task.threadId);
      },
    };
  }

  cancelThread(threadId: string, error: unknown) {
    const queue = this.queues.get(threadId);
    if (!queue) return;
    this.queues.delete(threadId);
    for (const task of queue) {
      if (task.state !== "pending" || task.settled) continue;
      task.settled = true;
      task.state = "done";
      task.reject(error);
    }
  }

  private removePending(task: Task) {
    const queue = this.queues.get(task.threadId);
    if (!queue) return;
    const index = queue.indexOf(task);
    if (index >= 0) queue.splice(index, 1);
    if (queue.length === 0) this.queues.delete(task.threadId);
  }

  private available(task: Task) {
    const wildcard = this.locks.get("*");
    if (task.mode === "read") {
      if (task.target === undefined) return true;
      const lock = this.locks.get(task.target);
      return lock?.writer === undefined && wildcard?.writer === undefined;
    }
    if (task.target === undefined) return true;
    if (task.target === "*") return this.locks.size === 0;
    return this.locks.get(task.target) === undefined && this.locks.get("*") === undefined;
  }

  private takeLock(task: Task) {
    if (task.target === undefined) return;
    let lock = this.locks.get(task.target);
    if (!lock) {
      lock = { readers: new Set() };
      this.locks.set(task.target, lock);
    }
    if (task.mode === "read") lock.readers.add(task);
    else lock.writer = task;
  }

  private releaseLock(task: Task) {
    if (task.target === undefined) return;
    const lock = this.locks.get(task.target);
    if (!lock) return;
    if (task.mode === "read") lock.readers.delete(task);
    else if (lock.writer === task) delete lock.writer;
    if (lock.readers.size === 0 && lock.writer === undefined) this.locks.delete(task.target);
  }

  private pump(threadId: string) {
    if (this.active.has(threadId)) return;
    const queue = this.queues.get(threadId);
    if (!queue) return;
    while (queue.length > 0) {
      const task = queue[0]!;
      if (task.state !== "pending") {
        queue.shift();
        continue;
      }
      if (!this.available(task)) return;
      queue.shift();
      if (queue.length === 0) this.queues.delete(threadId);
      this.start(task);
      return;
    }
    this.queues.delete(threadId);
  }

  private pumpAll() {
    for (const threadId of this.queues.keys()) this.pump(threadId);
  }

  private start(task: Task) {
    task.state = "running";
    this.active.set(task.threadId, task);
    this.takeLock(task);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      task.state = "done";
      this.releaseLock(task);
      if (this.active.get(task.threadId) === task) this.active.delete(task.threadId);
      this.pumpAll();
    };
    if (!task.settled) {
      task.settled = true;
      task.resolve(release);
    }
  }
}
