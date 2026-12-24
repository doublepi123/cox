import { describe, expect, it, vi } from "vite-plus/test";
import {
  createComputerAppApprovals,
  type ComputerAppDecision,
  type ComputerAppTarget,
} from "./app-approval.ts";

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
    const follower = approvals.authorize({ ...target, write: true });
    await Promise.resolve();
    approvals.revoke();
    resolve(true);
    await expect(pending).resolves.toBe(false);
    await expect(follower).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledOnce();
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

  it("keeps workflow resume prompts independent from pending app approvals", async () => {
    const appResult = Promise.withResolvers<ComputerAppDecision>();
    const resumeResult = Promise.withResolvers<ComputerAppDecision>();
    const prompt = vi
      .fn<(target: ComputerAppTarget) => Promise<ComputerAppDecision>>()
      .mockImplementationOnce(() => appResult.promise)
      .mockImplementationOnce(() => resumeResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const app = approvals.authorize(target);
    const resume = approvals.authorize({ ...target, resumeWorkflow: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt.mock.calls[1]?.[0]?.resumeWorkflow).toBe(true);
    appResult.resolve(true);
    resumeResult.resolve(true);
    await expect(app).resolves.toBe(true);
    await expect(resume).resolves.toBe(true);
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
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

  it("cancels only an aborted caller while the shared prompt still grants followers", async () => {
    const promptResult = Promise.withResolvers<boolean>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const controller = new AbortController();
    const failed = approvals.authorize({ ...target, signal: controller.signal });
    const waiting = approvals.authorize(target);
    await Promise.resolve();
    controller.abort();
    await expect(failed).rejects.toMatchObject({ code: "cancelled" });
    expect(prompt).toHaveBeenCalledOnce();
    promptResult.resolve(true);
    await expect(waiting).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
  });

  it("ignores a late answer after every caller aborts", async () => {
    const promptResult = Promise.withResolvers<boolean>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = approvals.authorize({ ...target, signal: firstController.signal });
    const second = approvals.authorize({ ...target, signal: secondController.signal });
    await Promise.resolve();
    firstController.abort();
    await expect(first).rejects.toMatchObject({ code: "cancelled" });
    expect(prompt).toHaveBeenCalledOnce();
    secondController.abort();
    await expect(second).rejects.toMatchObject({ code: "cancelled" });
    promptResult.resolve(true);
    await Promise.resolve();
    expect(approvals.list(target.threadId)).toEqual([]);
    const nextResult = Promise.withResolvers<boolean>();
    prompt.mockImplementationOnce(() => nextResult.promise);
    const next = approvals.authorize(target);
    await Promise.resolve();
    expect(prompt).toHaveBeenCalledTimes(2);
    nextResult.resolve(true);
    await expect(next).resolves.toBe(true);
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
  });

  it("cancels only an aborted follower while the shared prompt still grants", async () => {
    const promptResult = Promise.withResolvers<boolean>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const controller = new AbortController();
    const leader = approvals.authorize(target);
    const follower = approvals.authorize({ ...target, signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await expect(follower).rejects.toMatchObject({ code: "cancelled" });
    promptResult.resolve(true);
    await expect(leader).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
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

  it("does not let a pending read granted observe authorize a concurrent write", async () => {
    const promptResult = Promise.withResolvers<ComputerAppDecision>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const read = approvals.authorize(target);
    const write = approvals.authorize({ ...target, write: true });
    await Promise.resolve();
    promptResult.resolve("observe");
    await expect(read).resolves.toBe(true);
    await expect(write).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledOnce();
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "observe",
      },
    ]);
    await expect(approvals.authorize(target)).resolves.toBe(true);
    await expect(approvals.authorize({ ...target, write: true })).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("lets a concurrent read use an observe decision requested by a write", async () => {
    const promptResult = Promise.withResolvers<ComputerAppDecision>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const write = approvals.authorize({ ...target, write: true });
    const read = approvals.authorize(target);
    await Promise.resolve();
    promptResult.resolve("observe");
    await expect(write).resolves.toBe(false);
    await expect(read).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "observe",
      },
    ]);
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

  it("does not let one once decision cover concurrent calls", async () => {
    const first = Promise.withResolvers<ComputerAppDecision>();
    const second = Promise.withResolvers<ComputerAppDecision>();
    const prompt = vi
      .fn<() => Promise<ComputerAppDecision>>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const approvals = createComputerAppApprovals(prompt);
    const original = approvals.authorize({ ...target, write: true });
    const follower = approvals.authorize({ ...target, write: true });
    let followerSettled = false;
    follower.then(() => {
      followerSettled = true;
    });
    await Promise.resolve();
    first.resolve("once");
    await expect(original).resolves.toBe(true);
    await Promise.resolve();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(followerSettled).toBe(false);
    expect(approvals.list(target.threadId)).toEqual([]);
    second.resolve(false);
    await expect(follower).resolves.toBe(false);
    expect(approvals.list(target.threadId)).toEqual([]);
  });

  it("prompts once for overlapping identical task-eligible calls", async () => {
    const promptResult = Promise.withResolvers<ComputerAppDecision>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const read = approvals.authorize(target);
    const write = approvals.authorize({ ...target, write: true });
    await Promise.resolve();
    promptResult.resolve("task");
    await expect(read).resolves.toBe(true);
    await expect(write).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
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

  it("combines foreground approval with a new app grant for the live original caller", async () => {
    const prompt = vi.fn<(request: ComputerAppTarget) => Promise<ComputerAppDecision>>(
      async () => true,
    );
    const approvals = createComputerAppApprovals(prompt);
    const approved = vi.fn();
    const foreground = { reason: "Press Enter in the focused dialog", approved };
    await expect(approvals.authorize({ ...target, write: true, foreground })).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0]?.[0]?.foreground).toBe(foreground);
    expect(approved).toHaveBeenCalledOnce();
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
  });

  it.each([true, "task", "once"] as const)(
    "includes foreground in a confirmed %s decision",
    async (decision) => {
      const prompt = vi.fn<(request: ComputerAppTarget) => Promise<ComputerAppDecision>>(
        async () => decision,
      );
      const approvals = createComputerAppApprovals(prompt);
      const approved = vi.fn();
      const foreground = { reason: "Deliver the key press to the app", approved };
      await expect(approvals.authorize({ ...target, write: true, foreground })).resolves.toBe(true);
      expect(prompt).toHaveBeenCalledOnce();
      expect(prompt.mock.calls[0]?.[0]?.foreground).toBe(foreground);
      expect(approved).toHaveBeenCalledOnce();
    },
  );

  it.each([false, "observe"] as const)(
    "does not approve foreground for a %s decision",
    async (decision) => {
      const prompt = vi.fn<(request: ComputerAppTarget) => Promise<ComputerAppDecision>>(
        async () => decision,
      );
      const approvals = createComputerAppApprovals(prompt);
      const approved = vi.fn();
      await expect(
        approvals.authorize({
          ...target,
          write: true,
          foreground: { reason: "Deliver the key press to the app", approved },
        }),
      ).resolves.toBe(false);
      expect(approved).not.toHaveBeenCalled();
    },
  );

  it("does not persist foreground approval from a once decision", async () => {
    const prompt = vi
      .fn<(request: ComputerAppTarget) => Promise<ComputerAppDecision>>()
      .mockResolvedValueOnce("once")
      .mockResolvedValueOnce(false);
    const approvals = createComputerAppApprovals(prompt);
    const approved = vi.fn();
    const foreground = { reason: "Deliver the key press to the app", approved };
    await expect(approvals.authorize({ ...target, write: true, foreground })).resolves.toBe(true);
    expect(approved).toHaveBeenCalledOnce();
    expect(approvals.list(target.threadId)).toEqual([]);
    await expect(approvals.authorize({ ...target, write: true, foreground })).resolves.toBe(false);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(approved).toHaveBeenCalledOnce();
  });

  it("does not approve foreground from a cached app grant", async () => {
    const prompt = vi.fn(async (): Promise<ComputerAppDecision> => true);
    const approvals = createComputerAppApprovals(prompt);
    const approved = vi.fn();
    await expect(approvals.authorize({ ...target, write: true })).resolves.toBe(true);
    await expect(
      approvals.authorize({
        ...target,
        write: true,
        foreground: { reason: "Type into the app", approved },
      }),
    ).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    expect(approved).not.toHaveBeenCalled();
  });

  it("approves foreground only for the original caller, not a pending follower", async () => {
    const promptResult = Promise.withResolvers<ComputerAppDecision>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const originalApproved = vi.fn();
    const followerApproved = vi.fn();
    const original = approvals.authorize({
      ...target,
      write: true,
      foreground: { reason: "First foreground reason", approved: originalApproved },
    });
    const follower = approvals.authorize({
      ...target,
      write: true,
      foreground: { reason: "Second foreground reason", approved: followerApproved },
    });
    await Promise.resolve();
    promptResult.resolve("task");
    await expect(original).resolves.toBe(true);
    await expect(follower).resolves.toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    expect(originalApproved).toHaveBeenCalledOnce();
    expect(followerApproved).not.toHaveBeenCalled();
  });

  it("does not approve foreground for an aborted caller while a follower keeps the app grant", async () => {
    const promptResult = Promise.withResolvers<ComputerAppDecision>();
    const prompt = vi.fn(() => promptResult.promise);
    const approvals = createComputerAppApprovals(prompt);
    const controller = new AbortController();
    const originalApproved = vi.fn();
    const followerApproved = vi.fn();
    const original = approvals.authorize({
      ...target,
      write: true,
      signal: controller.signal,
      foreground: { reason: "Aborted foreground reason", approved: originalApproved },
    });
    const follower = approvals.authorize({
      ...target,
      write: true,
      foreground: { reason: "Follower foreground reason", approved: followerApproved },
    });
    await Promise.resolve();
    controller.abort();
    await expect(original).rejects.toMatchObject({ code: "cancelled" });
    promptResult.resolve(true);
    await expect(follower).resolves.toBe(true);
    expect(originalApproved).not.toHaveBeenCalled();
    expect(followerApproved).not.toHaveBeenCalled();
    expect(approvals.list(target.threadId)).toEqual([
      {
        app: target.app,
        pid: target.pid,
        processStart: target.processStart,
        access: "session",
      },
    ]);
  });

  it("never approves foreground for cancelled or revoked prompts", async () => {
    const cancelledResult = Promise.withResolvers<ComputerAppDecision>();
    const cancelledPrompt = vi.fn(() => cancelledResult.promise);
    const cancelledApprovals = createComputerAppApprovals(cancelledPrompt);
    const cancelledApproved = vi.fn();
    const controller = new AbortController();
    const cancelled = cancelledApprovals.authorize({
      ...target,
      write: true,
      signal: controller.signal,
      foreground: { reason: "Cancelled foreground reason", approved: cancelledApproved },
    });
    await Promise.resolve();
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ code: "cancelled" });
    cancelledResult.resolve(true);
    await Promise.resolve();
    expect(cancelledApproved).not.toHaveBeenCalled();
    expect(cancelledApprovals.list(target.threadId)).toEqual([]);

    const revokedResult = Promise.withResolvers<ComputerAppDecision>();
    const revokedPrompt = vi.fn(() => revokedResult.promise);
    const revokedApprovals = createComputerAppApprovals(revokedPrompt);
    const revokedApproved = vi.fn();
    const revoked = revokedApprovals.authorize({
      ...target,
      write: true,
      foreground: { reason: "Revoked foreground reason", approved: revokedApproved },
    });
    await Promise.resolve();
    revokedApprovals.revokeApp(target.threadId, target.pid, target.processStart);
    revokedResult.resolve(true);
    await expect(revoked).resolves.toBe(false);
    expect(revokedApproved).not.toHaveBeenCalled();
    expect(revokedApprovals.list(target.threadId)).toEqual([]);
  });
});
