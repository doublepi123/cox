import { describe, expect, it } from "vite-plus/test";
import {
  isSubagentAssignmentTemplate,
  isSubagentTemplateHeading,
  subagentTaskObjective,
  subagentTaskTarget,
  subagentTaskTitle,
} from "./subagentTask.ts";

const workpoolPrompt = (task: string, extra = "") =>
  `Complete assignment thoroughly:\n\n<workpool pool="KnowledgeBuild" batch="KnowledgeBuild-1-b1">\nYou are a worker in pool \`KnowledgeBuild\`. Complete every item below in order.\nAfter EACH item, call \`yield\` once as \`{ key, data }\` or \`{ key, error }\`:\n- \`key\`: the item's 1-based number.\n- \`data\`: its self-contained outcome/evidence value.\n\nThe tool tells you which keys remain; the final key ends the turn automatically.\nNEVER combine several items into one yield.\n${"Follow the pool instructions. ".repeat(12)}\n## Item 1\n\n${task}\n${extra}\n## Item 2\n\nFollow up on the second item.\n</workpool>`;

const sectionedTask = [
  "# Target",
  "- src/service/auth.go",
  "- src/service/auth_test.go",
  "",
  "# Change",
  "1. Modify authorization validation logic.",
  "2. Improve error handling.",
  "",
  "# Verification",
  "- Add unit tests.",
].join("\n");

const sectionedWorkpoolPrompt = `Complete assignment thoroughly:\n<workpool pool="audit">\nFollow the pool instructions.\n## Item 1\n${sectionedTask}\n## Item 2\n\nFollow up on the second item.\n</workpool>`;

describe("subagentTaskTitle", () => {
  it("keeps concrete titles and structured provider names", () => {
    expect(subagentTaskTitle("scout · Map the repository", "ignored")).toBe(
      "scout · Map the repository",
    );
    expect(subagentTaskTitle("alpha:review", "ignored")).toBe("alpha:review");
    expect(subagentTaskTitle("Check the event delivery contract", "")).toBe(
      "Check the event delivery contract",
    );
    expect(subagentTaskTitle("Explicit review", sectionedWorkpoolPrompt)).toBe("Explicit review");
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

  it("extracts the operation after generic Markdown sections in Workpool and plain Markdown", () => {
    for (const prompt of [sectionedWorkpoolPrompt, sectionedTask]) {
      const title = subagentTaskTitle(null, prompt);
      expect(title).toBe("Modify authorization validation logic.");
      expect(title).not.toContain("# Target");
      expect(title).not.toContain("# Change");
    }
    expect(subagentTaskTitle("# Target", "# Change\n1. Fix validation")).toBe("Fix validation");
    expect(subagentTaskTitle("# Target", "# Change\nReview policy")).toBe("Review policy");
    expect(subagentTaskTitle("# Target", "")).toBeNull();
    expect(subagentTaskTitle("# Context", "")).toBeNull();
  });

  it("rejects role-prefixed template headings but keeps real Markdown descriptions", () => {
    expect(subagentTaskTitle("scout · # Target", sectionedWorkpoolPrompt)).toBe(
      "Modify authorization validation logic.",
    );
    expect(subagentTaskTitle("scout · # Fix validation", sectionedWorkpoolPrompt)).toBe(
      "scout · Fix validation",
    );
    expect(subagentTaskTitle("# Fix validation", sectionedWorkpoolPrompt)).toBe("Fix validation");
  });

  it("extracts meaningful operations and semantic headings, then falls back to targets", () => {
    expect(
      subagentTaskTitle(null, "# Task\n1. Ship the parser.\n# Verification\n- Add tests."),
    ).toBe("Ship the parser.");
    expect(subagentTaskTitle(null, "# Fix validation\n- src/service/auth.go")).toBe(
      "Fix validation",
    );
    expect(subagentTaskTitle(null, "# Target\n- internal/auth")).toBe("auth");
    expect(subagentTaskTitle(null, "# Target\n- src/service/auth.go")).toBe("auth.go");
    expect(subagentTaskTitle(null, "# Context\nOnly background.")).toBeNull();
    expect(subagentTaskTitle(null, "# Target\n# Verification\n- Run tests.")).toBeNull();
  });

  it("falls back from generic roles to the prompt and returns null without a concrete task", () => {
    for (const role of ["scout", "worker", "explorer"]) {
      expect(subagentTaskTitle(role, "Audit the cache eviction path.")).toBe(
        "Audit the cache eviction path.",
      );
      expect(subagentTaskTitle(role, "")).toBeNull();
    }
    expect(subagentTaskTitle(null, "")).toBeNull();
    expect(subagentTaskTitle("task", "")).toBeNull();
    expect(
      subagentTaskTitle("scout", 'Complete assignment thoroughly:\n<workpool pool="empty">\n'),
    ).toBeNull();
  });

  it("keeps ordinary prompts for other providers on their first line", () => {
    const prompt = `Find all call sites\nand report paths unchanged.`;
    expect(subagentTaskTitle(null, prompt)).toBe("Find all call sites");
    const long = `Audit the cache eviction path.\n${"Detail line. ".repeat(10_000)}`;
    expect(subagentTaskTitle(null, long)).toBe("Audit the cache eviction path.");
  });

  it("keeps non-list version values instead of stripping them as ordinals", () => {
    expect(subagentTaskTitle(null, "1.2.3 release notes.")).toBe("1.2.3 release notes.");
    expect(subagentTaskTitle(null, "2.0 is broken.")).toBe("2.0 is broken.");
    expect(subagentTaskTitle(null, "2026.12 release notes.")).toBe("2026.12 release notes.");
    expect(subagentTaskTitle(null, "1. Fix validation")).toBe("Fix validation");
    expect(subagentTaskTitle(null, "1.2. Step validation")).toBe("Step validation");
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

  it("keeps Markdown sections and later items in the objective", () => {
    expect(subagentTaskObjective(sectionedWorkpoolPrompt)).toBe(
      `${sectionedTask}\n## Item 2\n\nFollow up on the second item.`,
    );
    expect(subagentTaskObjective(sectionedTask)).toBe(sectionedTask);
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

describe("subagentTaskTarget", () => {
  it("returns a short safe basename or module for Workpool targets", () => {
    expect(subagentTaskTarget(sectionedWorkpoolPrompt)).toBe("auth.go");
    expect(subagentTaskTarget(sectionedTask)).toBe("auth.go");
    expect(subagentTaskTarget("# Target\n- internal/auth")).toBe("auth");
    expect(subagentTaskTarget("# Target\n- `../../etc/passwd`")).toBe("passwd");
    expect(subagentTaskTarget("# Target\n- src/session/authz.go (legacy)")).toBe("authz.go");
    expect(subagentTaskTarget("# Target\n- src/auth.go:12")).toBe("auth.go");
    expect(subagentTaskTarget("# Target\n- C:\\repo\\auth.go")).toBe("auth.go");
    expect(subagentTaskTarget("Audit the cache eviction path.")).toBeNull();
    expect(subagentTaskTarget(null)).toBeNull();
  });

  it("keeps target names bounded", () => {
    const target = subagentTaskTarget(`# Target\n- src/${"a".repeat(200)}.ts`);
    expect(target).not.toBeNull();
    expect(target!.length).toBeLessThanOrEqual(64);
    expect(target).not.toContain("/");
  });

  it("keeps URL credentials, query and fragment out of the target basename", () => {
    const targets = [
      "# Target\n- https://user:secret@example.com/repo/auth.go?token=secret#frag",
      "# Target\n- src/auth.go?token=secret#frag",
      "# Target\n- git@github.com:org/auth.go",
      "# Target\n- user:secret@host/auth.go?token=secret",
    ];
    for (const prompt of targets) {
      expect(subagentTaskTarget(prompt)).toBe("auth.go");
    }
    expect(subagentTaskTarget("# Target\n- https://user:secret@example.com")).toBeNull();
  });
});

describe("subagentTask Heading and template checks", () => {
  it("recognizes only Markdown template headings, not bare roles", () => {
    expect(isSubagentTemplateHeading("# Target")).toBe(true);
    expect(isSubagentTemplateHeading("## Item 1")).toBe(true);
    expect(isSubagentTemplateHeading("# Context")).toBe(true);
    expect(isSubagentTemplateHeading("# Requirements")).toBe(true);
    expect(isSubagentTemplateHeading("# 目标")).toBe(true);
    expect(isSubagentTemplateHeading("scout · # Target")).toBe(true);
    expect(isSubagentTemplateHeading("# Fix validation")).toBe(false);
    expect(isSubagentTemplateHeading("scout · # Fix validation")).toBe(false);
    expect(isSubagentTemplateHeading("task")).toBe(false);
    expect(isSubagentTemplateHeading("Target")).toBe(false);
    expect(isSubagentTemplateHeading("scout")).toBe(false);
    expect(isSubagentAssignmentTemplate("Complete assignment thoroughly:\n<workpool>\n")).toBe(
      true,
    );
    expect(isSubagentAssignmentTemplate("# Target")).toBe(false);
  });

  it("handles Chinese sectioned tasks", () => {
    const prompt = [
      "# 目标",
      "- src/service/auth.go",
      "- src/service/auth_test.go",
      "",
      "# 修改内容",
      "1. 修改鉴权校验逻辑。",
      "2. 改进错误处理。",
      "",
      "# 验证",
      "- 添加单元测试。",
    ].join("\n");
    expect(subagentTaskTitle(null, prompt)).toBe("修改鉴权校验逻辑。");
    expect(subagentTaskTarget(prompt)).toBe("auth.go");
    expect(subagentTaskObjective(prompt)).toBe(prompt);
  });
});
