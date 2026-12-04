import { describe, expect, it } from "vite-plus/test";

import { buildPrContentPrompt, buildThreadTitlePrompt } from "./textGenerationPrompts.ts";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("buildThreadTitlePrompt", () => {
  it("names the project to omit when generating or revising a title", () => {
    for (const previousTitle of [undefined, "Login failure"]) {
      const { prompt } = buildThreadTitlePrompt({
        message: "Fix login",
        projectTitle: "Sandbox",
        previousTitle,
      });
      expect(prompt).toContain('Omit the project name ("Sandbox")');
    }
  });

  it("prioritizes custom title instructions over generic length and format rules", () => {
    for (const previousTitle of [undefined, "Login failure"]) {
      const { prompt } = buildThreadTitlePrompt({
        message: "Fix the login failure",
        previousTitle,
        instructions: "Use Chinese and prefix every title with the team name.",
      });
      expect(prompt).toContain("Title instructions from the user:\nUse Chinese");
      expect(prompt).toContain("including on length and format, they win");
      expect(prompt).not.toContain("fewer than 40 characters");
    }
  });

  it("keeps the default limits for missing or blank title instructions", () => {
    for (const previousTitle of [undefined, "Login failure"]) {
      for (const instructions of [undefined, " "]) {
        const { prompt } = buildThreadTitlePrompt({
          message: "Fix login",
          previousTitle,
          instructions,
        });
        expect(prompt).toContain("3-8 words, fewer than 40 characters.");
        expect(prompt).not.toContain("Title instructions from the user:");
      }
    }
  });
});

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildPrContentPrompt", () => {
  const change = {
    baseBranch: "main",
    headBranch: "feature/subtract",
    commitSummary: "Add subtract helper",
    diffSummary: "math.ts | 4 ++++",
    diffPatch: "+export function subtract(a: number, b: number) {",
  };
  const requiredHeadings =
    "body must be markdown and include headings '## Summary' and '## Testing'";

  it("lets custom instructions replace the default body format", () => {
    const { prompt } = buildPrContentPrompt({
      ...change,
      policy: {
        kind: "custom",
        inferRepositoryConventions: false,
        changeRequestInstructions:
          "Always leave the PR/MR description completely empty. Do not include headings, summaries, testing notes, or attribution.",
      },
    });
    expect(prompt).toContain("Always leave the PR/MR description completely empty.");
    expect(prompt).not.toContain(requiredHeadings);
  });

  it("asks for Summary and Testing headings when nothing overrides them", () => {
    expect(buildPrContentPrompt(change).prompt).toContain(requiredHeadings);
  });
});
