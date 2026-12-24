import { describe, expect, it } from "vite-plus/test";
import {
  appApprovalPrompt,
  foregroundApprovalDecision,
  foregroundApprovalPrompt,
  requestAppApproval,
  type AppApprovalPromptTarget,
  type NativePrompt,
} from "./approval-dialog.ts";

const target: AppApprovalPromptTarget = {
  app: "Preview",
  title: "Quarterly report.pdf",
  threadTitle: "Fix the invoice summary",
  agent: "Cox",
  windowId: "win-17",
};

const primaryButtons = ["Don't Allow", "Allow for This Task", "More Options…"];
const optionButtons = ["Cancel", "Once", "This Conversation", "Observe Only"];
const foregroundReason = "Press Escape to dismiss the modal dialog.";

function scriptedShow(responses: Array<number | Error>) {
  const prompts: NativePrompt[] = [];
  const show = async (prompt: NativePrompt): Promise<number> => {
    prompts.push(prompt);
    const response = responses[prompts.length - 1] as number | Error | undefined;
    if (response === undefined) throw new Error(`unexpected prompt ${prompts.length}`);
    if (response instanceof Error) throw response;
    return response;
  };
  return { prompts, show };
}

function promptAt(prompts: readonly NativePrompt[], index: number): NativePrompt {
  const prompt = prompts[index];
  if (prompt === undefined) throw new Error(`missing prompt ${index}`);
  return prompt;
}

describe("computer app approval", () => {
  it("asks once for task authorization and keeps longer-lived options behind More", async () => {
    const { prompts, show } = scriptedShow([1]);
    await expect(requestAppApproval("en-US", target, show)).resolves.toBe("task");
    expect(prompts).toHaveLength(1);
    const primary = promptAt(prompts, 0);
    expect(primary).toMatchObject({
      type: "question",
      buttons: primaryButtons,
      defaultId: 0,
      cancelId: 0,
    });
    expect(primary.message).toContain("Preview");
    expect(primary.detail).toContain("Preview · Quarterly report.pdf · win-17");
    expect(primary.detail).toContain("Fix the invoice summary · Cox");
    expect(primary.detail).not.toContain("Reason:");
  });

  it("combines app access and temporary foreground into one native decision", async () => {
    const { prompts, show } = scriptedShow([1]);
    await expect(
      requestAppApproval("en-US", { ...target, foreground: { reason: foregroundReason } }, show),
    ).resolves.toBe("task");
    expect(prompts).toHaveLength(1);
    const primary = promptAt(prompts, 0);
    expect(primary).toMatchObject({
      type: "question",
      buttons: primaryButtons,
      defaultId: 0,
      cancelId: 0,
    });
    expect(primary.message).toContain("Preview");
    expect(primary.message).toMatch(/foreground/i);
    expect(primary.detail).toContain(foregroundReason);
    expect(primary.detail.split(foregroundReason)).toHaveLength(2);
    expect(primary.detail).toContain("Preview · Quarterly report.pdf · win-17");
    expect(primary.detail).toContain("Fix the invoice summary · Cox");
  });

  it.each([0, 3, 4, 9, -1] as const)(
    "denies refusal, cancel and stale or invalid first-page answer %i without opening More",
    async (response) => {
      const { prompts, show } = scriptedShow([response]);
      await expect(requestAppApproval("en-US", target, show)).resolves.toBe(false);
      expect(prompts).toHaveLength(1);
      expect(promptAt(prompts, 0).buttons).toEqual(primaryButtons);
    },
  );

  it.each([
    [1, "once"],
    [2, true],
    [3, "observe"],
    [0, false],
    [4, false],
    [9, false],
    [-1, false],
  ] as const)(
    "opens options only after explicit More and maps answer %i to %s",
    async (options, decision) => {
      const { prompts, show } = scriptedShow([2, options]);
      await expect(requestAppApproval("en-US", target, show)).resolves.toBe(decision);
      expect(prompts).toHaveLength(2);
      expect(promptAt(prompts, 0).buttons).toEqual(primaryButtons);
      expect(promptAt(prompts, 1)).toMatchObject({
        type: "question",
        buttons: optionButtons,
        defaultId: 0,
        cancelId: 0,
      });
    },
  );

  it("returns Observe Only without granting task or foreground control", async () => {
    const { prompts, show } = scriptedShow([2, 3]);
    await expect(
      requestAppApproval("en-US", { ...target, foreground: { reason: foregroundReason } }, show),
    ).resolves.toBe("observe");
    expect(prompts).toHaveLength(2);
    expect(promptAt(prompts, 1).buttons).toEqual(optionButtons);
  });

  it("propagates a rejected primary prompt without opening More", async () => {
    const failure = new Error("window closed");
    const { prompts, show } = scriptedShow([failure]);
    await expect(requestAppApproval("en-US", target, show)).rejects.toBe(failure);
    expect(prompts).toHaveLength(1);
  });

  it("propagates a rejected options prompt", async () => {
    const failure = new Error("window closed");
    const { prompts, show } = scriptedShow([2, failure]);
    await expect(requestAppApproval("en-US", target, show)).rejects.toBe(failure);
    expect(prompts).toHaveLength(2);
  });

  it.each([
    [0, false],
    [1, true],
    [2, false],
    [9, false],
  ] as const)(
    "keeps workflow resume to one two-button decision for answer %i",
    async (response, decision) => {
      const { prompts, show } = scriptedShow([response]);
      await expect(
        requestAppApproval("en-US", { ...target, resumeWorkflow: true }, show),
      ).resolves.toBe(decision);
      expect(prompts).toHaveLength(1);
      const primary = promptAt(prompts, 0);
      expect(primary).toMatchObject({
        type: "question",
        buttons: ["Don't Allow", "Resume"],
        defaultId: 0,
        cancelId: 0,
      });
      expect(primary.detail).toContain("Preview · Quarterly report.pdf · win-17");
      expect(primary.detail).toContain("Fix the invoice summary · Cox");
    },
  );

  it("never folds foreground control into the resumed workflow prompt", async () => {
    const reason = "Send the missing keystroke after resuming.";
    const plain = appApprovalPrompt("en-US", { ...target, resumeWorkflow: true });
    const withForeground = appApprovalPrompt("en-US", {
      ...target,
      resumeWorkflow: true,
      foreground: { reason },
    });
    expect(withForeground).toEqual(plain);
    expect(withForeground.detail).not.toContain(reason);
    const { prompts, show } = scriptedShow([1]);
    await expect(
      requestAppApproval(
        "en-US",
        { ...target, resumeWorkflow: true, foreground: { reason } },
        show,
      ),
    ).resolves.toBe(true);
    expect(prompts).toHaveLength(1);
    expect(promptAt(prompts, 0)).toEqual(plain);
  });

  it("describes app and foreground scope without relaxing sensitive restrictions", () => {
    const normal = appApprovalPrompt("en-US", target);
    expect(normal.detail).toMatch(/destructive/i);
    expect(normal.detail).toMatch(/upload/i);
    const combined = appApprovalPrompt("en-US", {
      ...target,
      foreground: { reason: foregroundReason },
    });
    expect(combined.detail).toMatch(/destructive/i);
    expect(combined.detail).toMatch(/upload/i);
    expect(combined.detail).toMatch(/foreground/i);
    expect(combined.detail).toMatch(/pointer|keyboard/i);
    const foregroundOnly = foregroundApprovalPrompt("en-US", {
      ...target,
      reason: foregroundReason,
    });
    expect(foregroundOnly.detail).toMatch(/foreground/i);
    expect(foregroundOnly.detail).toMatch(/pointer|keyboard/i);
  });

  it("localizes the primary prompt and keeps options localized behind More", async () => {
    const reason = "按下 Esc 关闭弹窗。";
    const { prompts, show } = scriptedShow([2, 3]);
    await expect(
      requestAppApproval("zh-CN", { ...target, foreground: { reason } }, show),
    ).resolves.toBe("observe");
    expect(prompts).toHaveLength(2);
    const primary = promptAt(prompts, 0);
    const options = promptAt(prompts, 1);
    expect(primary.buttons).toEqual(["不允许", "允许本次任务", "更多选项…"]);
    expect(primary.defaultId).toBe(0);
    expect(primary.cancelId).toBe(0);
    expect(primary.message).toContain("Preview");
    expect(primary.detail).toContain(reason);
    expect(primary.detail).toContain("Preview · Quarterly report.pdf · win-17");
    expect(primary.detail).toContain("Fix the invoice summary · Cox");
    expect(primary.buttons.join("")).not.toContain("Allow");
    expect(options.buttons).toHaveLength(4);
    expect(options.buttons.every((label) => /[\u3400-\u9fff]/.test(label))).toBe(true);
    expect(options.buttons.join("")).not.toMatch(/Allow|Once|Conversation|Observe|Cancel/);
  });
});

describe("foreground-only approval prompt", () => {
  it("keeps one two-button prompt with the concrete reason and target first", () => {
    const reason = "Scroll the document to the final page.";
    const prompt = foregroundApprovalPrompt("en-US", {
      app: "Preview",
      title: "Quarterly report.pdf",
      agent: "Cox",
      threadTitle: "Fix the invoice summary",
      windowId: "win-17",
      reason,
    });
    expect(prompt).toMatchObject({
      type: "question",
      buttons: ["Cancel", "Allow"],
      defaultId: 0,
      cancelId: 0,
    });
    expect(prompt.buttons).not.toContain("More Options…");
    expect(prompt.message).toContain("Preview");
    expect(prompt.message).toMatch(/foreground/i);
    expect(prompt.detail).toContain(reason);
    expect(prompt.detail.split(reason)).toHaveLength(2);
    expect(prompt.detail).toContain("Preview · Quarterly report.pdf · win-17");
    expect(prompt.detail).toContain("Fix the invoice summary · Cox");
    expect(foregroundApprovalDecision(0)).toBe(false);
    expect(foregroundApprovalDecision(1)).toBe(true);
    expect(foregroundApprovalDecision(2)).toBe(false);
    expect(foregroundApprovalDecision(9)).toBe(false);
  });

  it("translates the foreground-only prompt without treating app metadata as UI copy", () => {
    const prompt = foregroundApprovalPrompt("zh-CN", {
      app: "预览",
      title: "报告.pdf",
      agent: "Cox",
      threadTitle: "修复摘要",
      windowId: "win-17",
      reason: "滚动到最后一页。",
    });
    expect(prompt.buttons).toEqual(["取消", "允许"]);
    expect(prompt.message).toContain("预览");
    expect(prompt.message).toContain("前台");
    expect(prompt.detail).toContain("滚动到最后一页。");
    expect(prompt.detail).toContain("预览 · 报告.pdf · win-17");
    expect(prompt.detail).toContain("修复摘要 · Cox");
    expect(prompt.buttons.join("")).not.toContain("Allow");
  });

  it("falls back to the window identity when app metadata is absent", () => {
    const prompt = foregroundApprovalPrompt("en-US", {
      agent: "Cox",
      threadTitle: "Fix the invoice summary",
      windowId: "win-17",
      reason: "Scroll the document to the final page.",
    });
    expect(prompt.message).toContain("this window");
    expect(prompt.buttons).toEqual(["Cancel", "Allow"]);
    expect(prompt.detail).toContain("win-17");
    expect(prompt.detail).toContain("Fix the invoice summary · Cox");
  });
});
