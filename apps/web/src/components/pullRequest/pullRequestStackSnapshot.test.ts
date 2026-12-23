import type { ThreadPullRequestLink } from "@t3tools/contracts";
import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { savedPullRequestStack } from "./pullRequestStackSnapshot";

const reference = {
  projectId: ProjectId.make("project"),
  host: "github.com",
  repository: "acme/app",
  number: 2,
} as const;

const link: ThreadPullRequestLink = {
  host: "github.com",
  repository: "acme/app",
  number: 2,
  url: "https://github.com/acme/app/pull/2",
  source: "stack",
  linkedAt: "2026-10-07T12:00:00Z",
  snapshot: {
    state: "open",
    title: "Second",
    headBranch: "feature/second",
    baseBranch: "main",
    isDraft: false,
    updatedAt: null,
    syncedAt: "2026-10-07T12:00:00Z",
  },
  stack: {
    kind: "native",
    id: "stack-10",
    number: 10,
    url: "https://github.com/acme/app/pull/10",
    base: "main",
    layers: [
      { number: 1, headBranch: "feature/first", state: "open" },
      { number: 2, headBranch: "feature/second", state: "open" },
      { number: 3, headBranch: "feature/third", state: "open" },
    ],
  },
};

describe("saved stack navigation", () => {
  it("follows a newer sibling's stack when the exact link was saved before a layer was added", () => {
    const olderTwoLayers: ThreadPullRequestLink = {
      ...link,
      stack: { ...link.stack!, layers: link.stack!.layers.slice(0, 2) },
    };
    const newerSibling: ThreadPullRequestLink = {
      ...link,
      number: 1,
      snapshot: { ...link.snapshot!, syncedAt: "2026-10-08T12:00:00Z" },
    };
    expect(
      savedPullRequestStack([olderTwoLayers, newerSibling], reference)?.layers.map(
        (layer) => layer.number,
      ),
    ).toEqual([1, 2, 3]);
  });

  it("ignores dismissed tombstones so they neither revive a stack nor shadow a live link", () => {
    const dismissedWithStack: ThreadPullRequestLink = {
      ...link,
      source: "stack-dismissed",
    };
    expect(savedPullRequestStack([dismissedWithStack], reference)).toBeNull();
    const newerDismissedWithoutStack: ThreadPullRequestLink = {
      ...link,
      source: "stack-dismissed",
      linkedAt: "2026-10-08T12:00:00Z",
      snapshot: null,
      stack: null,
    };
    expect(savedPullRequestStack([link, newerDismissedWithoutStack], reference)?.number).toBe(10);
  });
});
