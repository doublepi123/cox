import {
  ProjectId,
  SourceControlProviderKind,
  type PullRequestListEntry,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { PullRequestDetailGhost } from "./PullRequestGhosts";

const title = "إصلاح عرض قائمة طلبات الدمج";

const seed: PullRequestListEntry = {
  provider: SourceControlProviderKind.make("github"),
  host: "github.com",
  projectId: ProjectId.make("project"),
  projectTitle: "code",
  repository: "owner/repo",
  number: 7,
  title,
  url: "https://github.com/owner/repo/pull/7",
  author: null,
  headBranch: "feature",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 0,
  deletions: 0,
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  viewerReviewRequested: false,
  labels: [],
};

it("keeps a right-to-left pull request title's opening words while details load", async () => {
  await using screen = await render(<PullRequestDetailGhost seed={seed} />);
  await expect
    .element(screen.getByRole("heading", { level: 1, name: title }))
    .toHaveAttribute("dir", "rtl");
});
