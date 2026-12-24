import { describe, expect, it } from "vite-plus/test";

import { compactBranchLabel, resolveCheckoutBranch } from "./checkoutBranch.ts";

describe("compactBranchLabel", () => {
  it("keeps a long branch's start and end between letters", () => {
    expect(compactBranchLabel("feature/short")).toBe("feature/short");
    expect(compactBranchLabel("feature/very-long-branch-name")).toBe("feature/v…nch-name");
    expect(compactBranchLabel("fix/👨‍👩‍👧‍👦-family")).toBe("fix/…-family");
  });
});

describe("resolveCheckoutBranch", () => {
  it.each([
    ["the checkout's branch", { isRepo: true, refName: "feature" }, "feature"],
    ["no branch on a detached HEAD", { isRepo: true, refName: null }, null],
    ["the fallback until status loads", undefined, "main"],
    ["the fallback for an older server without isRepo", { refName: null }, "main"],
  ] as const)("shows %s", (_label, status, expected) => {
    expect(resolveCheckoutBranch(status, "main")).toBe(expected);
  });
});
