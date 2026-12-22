import { describe, expect, it } from "vite-plus/test";
import { subagentTaskObjective, subagentTaskTitle } from "./subagentTask.ts";

const workpoolPrompt = (task: string, extra = "") =>
  `Complete assignment thoroughly:\n\n<workpool pool="KnowledgeBuild" batch="KnowledgeBuild-1-b1">\nYou are a worker in pool \`KnowledgeBuild\`. Complete every item below in order.\nAfter EACH item, call \`yield\` once as \`{ key, data }\` or \`{ key, error }\`:\n- \`key\`: the item's 1-based number.\n- \`data\`: its self-contained outcome/evidence value.\n\nThe tool tells you which keys remain; the final key ends the turn automatically.\nNEVER combine several items into one yield.\n${"Follow the pool instructions. ".repeat(12)}\n## Item 1\n\n${task}\n${extra}\n## Item 2\n\nFollow up on the second item.\n</workpool>`;

describe("subagentTaskTitle", () => {
  it("keeps concrete titles and structured provider names", () => {
    expect(subagentTaskTitle("scout · Map the repository", "ignored")).toBe(
      "scout · Map the repository",
    );
    expect(subagentTaskTitle("alpha:review", "ignored")).toBe("alpha:review");
    expect(subagentTaskTitle("Check the event delivery contract", "")).toBe(
      "Check the event delivery contract",
    );
  });

  it("does not prefix the role to an extracted title", () => {
    const prompt = workpoolPrompt("Check the event delivery contract");
    expect(subagentTaskTitle("scout", prompt, "scout")).toBe("Check the event delivery contract");
  });

  it("finds the real Workpool task after a long template and drops format instructions", () => {
    const prompt = workpoolPrompt("Check the event delivery contract", "Keep producer checks.");
    expect(prompt.length).toBeGreaterThan(500);
    const title = subagentTaskTitle("worker", prompt);
    expect(title).toBe("Check the event delivery contract");
    expect(title).not.toContain("Complete assignment");
    expect(title).not.toContain("workpool");
  });

  it("falls back from generic roles to the prompt and returns null without a concrete task", () => {
    for (const role of ["scout", "worker", "explorer"]) {
      expect(subagentTaskTitle(role, "Audit the cache eviction path.")).toBe(
        "Audit the cache eviction path.",
      );
      expect(subagentTaskTitle(role, "")).toBeNull();
    }
    expect(subagentTaskTitle(null, "")).toBeNull();
    expect(
      subagentTaskTitle("scout", 'Complete assignment thoroughly:\n<workpool pool="empty">\n'),
    ).toBeNull();
  });

  it("keeps ordinary prompts for other providers on their first line", () => {
    expect(subagentTaskTitle(null, "Find all call sites\nand report paths unchanged.")).toBe(
      "Find all call sites",
    );
  });
});

describe("subagentTaskObjective", () => {
  it("keeps the complete Workpool objective and later items for expansion", () => {
    const prompt = workpoolPrompt("Check the event delivery contract", "Keep producer checks.");
    expect(subagentTaskObjective(prompt)).toBe(
      [
        "Check the event delivery contract",
        "Keep producer checks.",
        "## Item 2",
        "",
        "Follow up on the second item.",
      ].join("\n"),
    );
    expect(subagentTaskObjective(prompt)).not.toContain("Complete assignment thoroughly");
    expect(subagentTaskObjective(prompt)).not.toContain("yield");
  });

  it("strips only the OMP assignment preamble from ordinary prompts", () => {
    expect(subagentTaskObjective("Complete assignment thoroughly:\n\nAudit the cache path.")).toBe(
      "Audit the cache path.",
    );
    expect(subagentTaskObjective("Audit the cache path.")).toBe("Audit the cache path.");
    expect(subagentTaskObjective("Complete assignment thoroughly:\n<workpool>\n")).toBeNull();
    expect(subagentTaskObjective(null)).toBeNull();
  });
});
