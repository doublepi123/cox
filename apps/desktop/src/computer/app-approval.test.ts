import { describe, expect, it, vi } from "vite-plus/test";
import { createComputerAppApprovals, type ComputerAppDecision } from "./app-approval.ts";

const target = {
  threadId: "task:one",
  threadTitle: "Fill a form",
  agent: "agent",
  windowId: "window:one",
  app: "TextEditor",
  title: "Draft",
  pid: 101,
  processStart: 500,
};

describe("native app approvals", () => {
  it("asks once for a thread and app process, and reauthorizes changes or revocation", async () => {
    const prompt = vi.fn(async () => true);
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    await expect(approvals.authorize({ ...target, windowId: "second-window" })).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledTimes(1);
    await approvals.authorize({ ...target, threadId: "task:two" });
    await approvals.authorize({ ...target, processStart: 600 });
    await approvals.authorize({ ...target, app: "Other" });
    expect(prompt).toHaveBeenCalledTimes(4);
    approvals.revoke(target.threadId);
    await approvals.authorize(target);
    expect(prompt).toHaveBeenCalledTimes(5);
  });

  it("never authorizes an incomplete identity or a pending approval revoked before response", async () => {
    let resolve = (_value: boolean) => {};
    const prompt = vi.fn(
      () =>
        new Promise<boolean>((accept) => {
          resolve = accept;
        }),
    );
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize({ ...target, processStart: 0 })).resolves.toBe(false);
    expect(prompt).not.toHaveBeenCalled();
    const pending = approvals.authorize(target);
    await Promise.resolve();
    approvals.revoke();
    resolve(true);
    await expect(pending).resolves.toBe(false);
  });

  it("caches a denial until revoked without prompting on every tool call", async () => {
    const prompt = vi.fn(async () => false);
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize(target)).resolves.toBe(false);
    await expect(approvals.authorize(target)).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("asks again for the exact resume even when an app grant was cached", async () => {
    const prompt = vi.fn(async () => true);
    prompt.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    await expect(approvals.authorize({ ...target, resumeWorkflow: true })).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledTimes(2);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it("propagates prompt expiry and cancellation without caching a decision", async () => {
    const expired = { code: "timeout" as const, message: "The approval prompt expired." };
    const cancelled = { code: "cancelled" as const, message: "The approval prompt was cancelled." };
    const prompt = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(expired)
      .mockRejectedValueOnce(cancelled)
      .mockResolvedValue(true);
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize(target)).rejects.toBe(expired);
    await expect(approvals.authorize(target)).rejects.toBe(cancelled);
    expect(approvals.list(target.threadId)).toEqual([]);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledTimes(3);
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
  });

  it("rejects aborting in-flight approvals without sharing or caching the aborted verdict", async () => {
    const promptResult = Promise.withResolvers<boolean>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const controller = new AbortController();
    const failed = approvals.authorize({ ...target, signal: controller.signal });
    const waiting = approvals.authorize(target);
    await Promise.resolve();
    controller.abort();
    await expect(failed).rejects.toMatchObject({ code: "cancelled" });
    promptResult.resolve(true);
    await expect(waiting).resolves.toBe(true);
    expect(approvals.list(target.threadId)).toEqual([]);
    prompt.mockResolvedValueOnce(true);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
  });

  it("rejects an already aborted signal without prompting or caching", async () => {
    const prompt = vi.fn(async () => true);
    const approvals = createComputerAppApprovals(prompt);
    const controller = new AbortController();
    controller.abort();
    await expect(
      approvals.authorize({ ...target, signal: controller.signal }),
    ).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(prompt).not.toHaveBeenCalled();
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("lists granted identities and revokes only the matching app process", async () => {
    const prompt = vi.fn(async () => true);
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize({ ...target, app: "Other", pid: 102 })).resolves.toBe(true);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(approvals.list(target.threadId)).toEqual([
      { app: "Other", pid: 102, processStart: target.processStart, access: "session" },
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
    expect(approvals.list("task:two")).toEqual([]);
    approvals.revokeApp(target.threadId, target.pid, target.processStart);
    expect(approvals.list(target.threadId)).toEqual([
      { app: "Other", pid: 102, processStart: target.processStart, access: "session" },
    ]);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledTimes(3);
  });

  it("does not list denied decisions and revokes pending app approvals before they grant", async () => {
    const promptResult = Promise.withResolvers<boolean>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const pending = approvals.authorize(target);
    await Promise.resolve();
    approvals.revokeApp(target.threadId, target.pid, target.processStart);
    promptResult.resolve(true);
    await expect(pending).resolves.toBe(false);
    expect(approvals.list(target.threadId)).toEqual([]);
    prompt.mockResolvedValueOnce(false);
    await expect(approvals.authorize(target)).resolves.toBe(false);
    expect(approvals.list(target.threadId)).toEqual([]);
  });

  it("grants observe for reads and blocks writes, foreground actions and resume", async () => {
    const prompt = vi.fn(async (): Promise<ComputerAppDecision> => "observe");
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "observe",
      },
    ]);
    await expect(approvals.authorize({ ...target, write: true })).resolves.toBe(false);
    await expect(approvals.authorize({ ...target, resumeWorkflow: true })).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("blocks writes when the user selects observe for a write request", async () => {
    const prompt = vi.fn(async (): Promise<ComputerAppDecision> => "observe");
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize({ ...target, write: true })).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledOnce();
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("consumes a once grant immediately", async () => {
    const prompt = vi
      .fn<() => Promise<ComputerAppDecision>>()
      .mockResolvedValueOnce("once")
      .mockResolvedValueOnce(false);
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize({ ...target, write: true })).resolves.toBe(true);
    expect(approvals.list(target.threadId)).toEqual([]);
    await expect(approvals.authorize(target)).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(approvals.list(target.threadId)).toEqual([]);
  });

  it("keeps a task grant until endTask and invalidates pending task approvals", async () => {
    const prompt = vi.fn(async (): Promise<ComputerAppDecision> => "task");
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "task",
      },
    ]);
    await expect(approvals.authorize({ ...target, write: true })).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    approvals.endTask(target.threadId);
    expect(approvals.list(target.threadId)).toEqual([]);
    const pendingResult = Promise.withResolvers<ComputerAppDecision>();
    const pendingPrompt = vi.fn(() => pendingResult.promise);
    const pendingApprovals = createComputerAppApprovals(pendingPrompt);
    const pending = pendingApprovals.authorize(target);
    await Promise.resolve();
    pendingApprovals.endTask(target.threadId);
    pendingResult.resolve("task");
    await expect(pending).resolves.toBe(false);
    expect(pendingApprovals.list(target.threadId)).toEqual([]);
  });

  it("downgrades grants to observe and invalidates pending approvals", async () => {
    const prompt = vi.fn(async (): Promise<ComputerAppDecision> => true);
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    approvals.restrict(target.threadId, target.pid, target.processStart, "observe");
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "observe",
      },
    ]);
    await expect(approvals.authorize({ ...target, write: true })).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledOnce();
    const pendingResult = Promise.withResolvers<ComputerAppDecision>();
    const pendingPrompt = vi
      .fn<() => Promise<ComputerAppDecision>>()
      .mockImplementationOnce(() => pendingResult.promise)
      .mockResolvedValueOnce(true);
    const pendingApprovals = createComputerAppApprovals(pendingPrompt);
    const pending = pendingApprovals.authorize(target);
    await Promise.resolve();
    pendingApprovals.restrict(target.threadId, target.pid, target.processStart, "observe");
    pendingResult.resolve(true);
    await expect(pending).resolves.toBe(false);
    expect(pendingApprovals.list(target.threadId)).toEqual([]);
    await expect(pendingApprovals.authorize(target)).resolves.toBe(true);
    expect(pendingApprovals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
  });

  it("clears grants and cached denials when the user chooses to ask again", async () => {
    const prompt = vi
      .fn<() => Promise<ComputerAppDecision>>()
      .mockResolvedValueOnce("task")
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const approvals = createComputerAppApprovals(prompt);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    approvals.restrict(target.threadId, target.pid, target.processStart, "ask");
    expect(approvals.list(target.threadId)).toEqual([]);
    await expect(approvals.authorize(target)).resolves.toBe(false);
    approvals.restrict(target.threadId, target.pid, target.processStart, "ask");
    await expect(approvals.authorize(target)).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledTimes(3);
  });
});
