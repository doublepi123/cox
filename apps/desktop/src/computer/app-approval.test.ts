import { describe, expect, it, vi } from "vite-plus/test";
import { createComputerAppApprovals } from "./app-approval.ts";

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
});
