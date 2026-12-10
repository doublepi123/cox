import { describe, expect, it } from "vite-plus/test";

import { formatProviderSkillDisplayName, matchInlineSkills } from "./inlineSkills.ts";

describe("formatProviderSkillDisplayName", () => {
  it.each(["code-review", "t3:foo"])("preserves %s without a display name", (name) => {
    expect(formatProviderSkillDisplayName({ name })).toBe(name);
  });

  it("prefers the trimmed provider display name", () => {
    expect(
      formatProviderSkillDisplayName({ name: "code-review", displayName: " Review changes " }),
    ).toBe("Review changes");
  });
});

it("keeps punctuation outside a matched namespaced skill", () => {
  const skill = { name: "pdf:pdf" };
  expect([...matchInlineSkills("请用，$pdf:pdf。", [skill])]).toEqual([
    { start: 3, end: 11, skill, rawText: "$pdf:pdf" },
  ]);
});
