import { GitCommandError } from "@t3tools/contracts";
import { setLanguagePreference } from "../i18n";
import { offersWorkspaceModes, toBranchActionErrorMessage } from "./BranchToolbar.logic";
import { type VcsRef } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { dedupeRemoteBranchesWithLocalMatches } from "@t3tools/shared/git";
import {
  deriveLocalBranchNameFromRemoteRef,
  resolveBranchSelectionTarget,
  shouldReuseBranchCheckout,
  resolveDraftEnvModeAfterBranchChange,
  resolveEffectiveEnvMode,
  resolveBranchToolbarPrBranch,
  resolveBranchToolbarValue,
  resolveLocalCheckoutBranchMismatch,
  resolveLockedWorkspaceLabel,
  sanitizeNewRefName,
  shouldIncludeBranchPickerItem,
} from "./BranchToolbar.logic";

describe("toBranchActionErrorMessage", () => {
  it("shows a Git failure's detail without the operation and cwd", () => {
    const error = new GitCommandError({
      operation: "GitVcsDriver.switchRef.checkout",
      command: "git",
      cwd: "/tmp/repo",
      detail: "Commit, stash, or discard them, then switch again.",
    });

    expect(toBranchActionErrorMessage(error)).toBe(
      "Commit, stash, or discard them, then switch again.",
    );
    expect(toBranchActionErrorMessage(new Error("boom"))).toBe("boom");
  });

  it("translates Git pull and missing-worktree details in English and Chinese", () => {
    const pull = new GitCommandError({
      operation: "GitVcsDriver.pull",
      command: "git",
      cwd: "/tmp/repo",
      detail:
        "Your local changes are blocking the pull. Commit, stash, or discard them, then pull again.",
    });
    const missing = new GitCommandError({
      operation: "GitVcsDriver.switchRef.checkout",
      command: "git",
      cwd: "/tmp/repo",
      detail:
        "Worktree missing. If moved: git worktree repair <new folder>. If deleted: git worktree remove <folder>. Folder: /tmp/My Repo/worktree",
    });
    using _english = { [Symbol.dispose]: () => setLanguagePreference("system") };
    setLanguagePreference("en");
    expect(toBranchActionErrorMessage(pull)).toBe(
      "Your local changes are blocking the pull. Commit, stash, or discard them, then pull again.",
    );
    expect(toBranchActionErrorMessage(missing)).toContain("Folder: /tmp/My Repo/worktree");
    setLanguagePreference("zh");
    expect(toBranchActionErrorMessage(pull)).toBe(
      "你的本地更改阻止了拉取。请提交、暂存或丢弃这些更改后再拉取。",
    );
    expect(toBranchActionErrorMessage(missing)).toBe(
      "工作树缺失。如果已移动：git worktree repair <新文件夹>。如果已删除：git worktree remove <文件夹>。文件夹：/tmp/My Repo/worktree",
    );
  });
});

describe("resolveDraftEnvModeAfterBranchChange", () => {
  it("switches to local mode when returning from an existing worktree to the main worktree", () => {
    expect(
      resolveDraftEnvModeAfterBranchChange({
        nextWorktreePath: null,
        currentWorktreePath: "/repo/.t3/worktrees/feature-a",
        effectiveEnvMode: "worktree",
      }),
    ).toBe("local");
  });

  it("uses worktree mode when selecting a ref already attached to a worktree", () => {
    expect(
      resolveDraftEnvModeAfterBranchChange({
        nextWorktreePath: "/repo/.t3/worktrees/feature-a",
        currentWorktreePath: null,
        effectiveEnvMode: "local",
      }),
    ).toBe("worktree");
  });
});

describe("resolveBranchToolbarValue", () => {
  it.each([
    ["local", null, "feature", "feature"],
    ["local", null, null, null],
    ["worktree", "/repo-wt", null, null],
    ["worktree", null, null, "main"],
  ] as const)(
    "resolves the branch in %s mode with worktree %s and HEAD %s",
    (envMode, activeWorktreePath, currentGitBranch, expected) => {
      expect(
        resolveBranchToolbarValue({
          envMode,
          activeWorktreePath,
          activeThreadBranch: "main",
          currentGitBranch,
        }),
      ).toBe(expected);
    },
  );
});

describe("resolveBranchToolbarPrBranch", () => {
  it("hides PR state while an optimistic branch switch is in flight", () => {
    expect(
      resolveBranchToolbarPrBranch({
        activeThreadBranch: "feature/current",
        resolvedActiveBranch: "feature/next",
      }),
    ).toBeNull();
  });
});

describe("resolveLocalCheckoutBranchMismatch", () => {
  it("detects when a local thread is associated with a different branch than the checkout", () => {
    expect(
      resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: "local",
        activeWorktreePath: null,
        activeThreadBranch: "feature/thread",
        currentGitBranch: "feature/current",
      }),
    ).toEqual({
      threadBranch: "feature/thread",
      currentBranch: "feature/current",
    });
  });

  it("ignores dedicated worktrees because their checkout is already thread-scoped", () => {
    expect(
      resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: "worktree",
        activeWorktreePath: "/repo/.t3/worktrees/feature-thread",
        activeThreadBranch: "feature/thread",
        currentGitBranch: "feature/current",
      }),
    ).toBeNull();
  });
});

describe("resolveEffectiveEnvMode", () => {
  it("keeps a server thread in worktree mode while its worktree is still being created", () => {
    expect(
      resolveEffectiveEnvMode({
        activeWorktreePath: null,
        hasServerThread: true,
        draftThreadEnvMode: undefined,
        preparingWorktree: true,
      }),
    ).toBe("worktree");
    expect(
      resolveEffectiveEnvMode({
        activeWorktreePath: null,
        hasServerThread: true,
        draftThreadEnvMode: undefined,
      }),
    ).toBe("local");
  });
});

describe("resolveLockedWorkspaceLabel", () => {
  it.each([
    ["/home/me/.t3/worktrees/app/t3-ff466c42", "t3-ff466c42"],
    ["/home/me/.t3/worktrees/app/t3-ff466c42/", "t3-ff466c42"],
    ["C:\\Users\\me\\worktrees\\feature-x", "feature-x"],
  ])("names the worktree at %s", (path, label) => {
    expect(resolveLockedWorkspaceLabel(path, "worktree")).toBe(label);
  });
});

describe("deriveLocalBranchNameFromRemoteRef", () => {
  it("strips the whole remote name when it is known", () => {
    expect(deriveLocalBranchNameFromRemoteRef("team/origin/feature", "team/origin")).toBe(
      "feature",
    );
  });

  it("supports remote names that contain slashes", () => {
    expect(deriveLocalBranchNameFromRemoteRef("my-org/upstream/feature/demo")).toBe(
      "upstream/feature/demo",
    );
  });
});

describe("dedupeRemoteBranchesWithLocalMatches", () => {
  it("hides remote refs when the matching local ref exists", () => {
    const input: VcsRef[] = [
      {
        name: "feature/demo",
        current: false,
        isDefault: false,
        worktreePath: null,
      },
      {
        name: "origin/feature/demo",
        isRemote: true,
        remoteName: "origin",
        current: false,
        isDefault: false,
        worktreePath: null,
      },
      {
        name: "origin/feature/remote-only",
        isRemote: true,
        remoteName: "origin",
        current: false,
        isDefault: false,
        worktreePath: null,
      },
    ];

    expect(dedupeRemoteBranchesWithLocalMatches(input).map((ref) => ref.name)).toEqual([
      "feature/demo",
      "origin/feature/remote-only",
    ]);
  });

  it("keeps non-origin remote refs visible when git tracks with first-slash local naming", () => {
    const input: VcsRef[] = [
      {
        name: "upstream/feature",
        current: false,
        isDefault: false,
        worktreePath: null,
      },
      {
        name: "my-org/upstream/feature",
        isRemote: true,
        remoteName: "my-org/upstream",
        current: false,
        isDefault: false,
        worktreePath: null,
      },
    ];

    expect(dedupeRemoteBranchesWithLocalMatches(input).map((ref) => ref.name)).toEqual([
      "upstream/feature",
      "my-org/upstream/feature",
    ]);
  });
});

describe("resolveBranchSelectionTarget", () => {
  it("asks Git to switch when a listed ref might be stale in the active checkout", () => {
    const target = resolveBranchSelectionTarget({
      activeProjectCwd: "/repo",
      activeWorktreePath: null,
      refName: { isDefault: true, worktreePath: "/repo" },
    });
    expect(shouldReuseBranchCheckout(target, "/repo", true)).toBe(false);
    expect(shouldReuseBranchCheckout(target, "/repo", false)).toBe(true);
    expect(shouldReuseBranchCheckout(target, "/repo/feature", true)).toBe(true);
  });
  it("reuses an existing secondary worktree for the selected ref", () => {
    expect(
      resolveBranchSelectionTarget({
        activeProjectCwd: "/repo",
        activeWorktreePath: "/repo/.t3/worktrees/feature-a",
        refName: {
          isDefault: false,
          worktreePath: "/repo/.t3/worktrees/feature-b",
        },
      }),
    ).toEqual({
      checkoutCwd: "/repo/.t3/worktrees/feature-b",
      nextWorktreePath: "/repo/.t3/worktrees/feature-b",
      reuseExistingWorktree: true,
    });
  });

  it("switches back to the main repo when the ref already lives there", () => {
    expect(
      resolveBranchSelectionTarget({
        activeProjectCwd: "/repo",
        activeWorktreePath: "/repo/.t3/worktrees/feature-a",
        refName: {
          isDefault: true,
          worktreePath: "/repo",
        },
      }),
    ).toEqual({
      checkoutCwd: "/repo",
      nextWorktreePath: null,
      reuseExistingWorktree: true,
    });
  });

  it("keeps checkout in the current worktree for non-default refs", () => {
    expect(
      resolveBranchSelectionTarget({
        activeProjectCwd: "/repo",
        activeWorktreePath: "/repo/.t3/worktrees/feature-a",
        refName: {
          isDefault: false,
          worktreePath: null,
        },
      }),
    ).toEqual({
      checkoutCwd: "/repo/.t3/worktrees/feature-a",
      nextWorktreePath: "/repo/.t3/worktrees/feature-a",
      reuseExistingWorktree: false,
    });
  });
});

describe("shouldIncludeBranchPickerItem", () => {
  it("keeps the synthetic checkout PR item visible for gh pr checkout input", () => {
    expect(
      shouldIncludeBranchPickerItem({
        itemValue: "__checkout_pull_request__:1359",
        normalizedQuery: "gh pr checkout 1359",
        createBranchItemValue: "__create_new_branch__:gh pr checkout 1359",
        checkoutPullRequestItemValue: "__checkout_pull_request__:1359",
      }),
    ).toBe(true);
  });

  it("surfaces an existing ref matching the sanitized query", () => {
    expect(
      shouldIncludeBranchPickerItem({
        itemValue: "new-branch",
        normalizedQuery: "new branch",
        createBranchItemValue: null,
        checkoutPullRequestItemValue: null,
      }),
    ).toBe(true);
  });

  it("matches a Greek branch when the lowercased query ends in final sigma", () => {
    for (const normalizedQuery of ["feature/ΟΣ".toLowerCase(), "feature/οσ"]) {
      expect(
        shouldIncludeBranchPickerItem({
          itemValue: "feature/ΟΣΑ",
          normalizedQuery,
          createBranchItemValue: null,
          checkoutPullRequestItemValue: null,
        }),
      ).toBe(true);
    }
  });
});

describe("sanitizeNewRefName", () => {
  it("collapses a run of whitespace into a single dash", () => {
    expect(sanitizeNewRefName("new   branch")).toBe("new-branch");
  });

  it("replaces tabs, which git rejects just like spaces", () => {
    expect(sanitizeNewRefName("new\tbranch")).toBe("new-branch");
  });

  it("preserves whitespace that git accepts", () => {
    expect(sanitizeNewRefName("new\u00a0branch")).toBe("new\u00a0branch");
    expect(sanitizeNewRefName("new\u2009branch")).toBe("new\u2009branch");
    expect(sanitizeNewRefName(" \t\u3000topic\u00a0\n ")).toBe("\u3000topic\u00a0");
    expect(sanitizeNewRefName("\u3000")).toBe("\u3000");
  });

  it("does not collapse dashes the user typed", () => {
    expect(sanitizeNewRefName("new - branch")).toBe("new---branch");
    expect(sanitizeNewRefName("foo--bar")).toBe("foo--bar");
  });
});

describe("offersWorkspaceModes", () => {
  it("offers worktrees from a repository or tracked repositories, never in No project", () => {
    const folder = { isScratchProject: false, isGitRepo: false, tracksGitRepositories: false };
    expect(offersWorkspaceModes(folder)).toBe(false);
    expect(offersWorkspaceModes({ ...folder, isGitRepo: true })).toBe(true);
    expect(offersWorkspaceModes({ ...folder, tracksGitRepositories: true })).toBe(true);
    // Git status assumes a repository until it loads.
    expect(offersWorkspaceModes({ ...folder, isScratchProject: true, isGitRepo: true })).toBe(
      false,
    );
  });
});
