import { describe, expect, it } from "@effect/vitest";

import { parseGitfileTarget } from "./gitfile.ts";

describe("parseGitfileTarget", () => {
  it("reads the target after the gitdir prefix", () => {
    expect(parseGitfileTarget("gitdir: /repo/.git/worktrees/feature\n")).toBe(
      "/repo/.git/worktrees/feature",
    );
    expect(parseGitfileTarget("gitdir: ../.git/worktrees/feature\r\n")).toBe(
      "../.git/worktrees/feature",
    );
  });

  it("keeps Unicode line separators and whitespace inside the target", () => {
    expect(parseGitfileTarget("gitdir: /repo/.git/worktrees/feature\u2028tools\n")).toBe(
      "/repo/.git/worktrees/feature\u2028tools",
    );
    expect(parseGitfileTarget("gitdir: /repo/.bare\u00a0\n")).toBe("/repo/.bare\u00a0");
  });

  it("refuses a pointer without the prefix or without a target", () => {
    expect(parseGitfileTarget("")).toBeUndefined();
    expect(parseGitfileTarget("gitdir:")).toBeUndefined();
    expect(parseGitfileTarget("gitdir: \n")).toBeUndefined();
    expect(parseGitfileTarget(" gitdir: /repo\n")).toBeUndefined();
  });
});
