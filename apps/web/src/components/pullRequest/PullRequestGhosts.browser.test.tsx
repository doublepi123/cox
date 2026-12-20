import {
  ProjectId,
  SourceControlProviderKind,
  type PullRequestListEntry,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import appCss from "~/index.css?inline";
import { render } from "../../../test/render";
import { PullRequestDetailGhost, PullRequestListGhost } from "./PullRequestGhosts";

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

it("wraps a long pull request title to two lines while details load", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const longTitle =
    "Make the pull request header readable when the title is far too long for one line";
  await using screen = await render(
    <div style={{ width: 360 }}>
      <PullRequestDetailGhost seed={{ ...seed, title: longTitle }} />
    </div>,
  );
  const heading = screen.getByRole("heading", { level: 1, name: longTitle });
  await expect.element(heading).toBeVisible();
  const element = heading.element() as HTMLElement;
  const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
  expect(element.clientHeight).toBeGreaterThan(lineHeight * 1.5);
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
});

it("lets a list caller name what it is loading", async () => {
  await using screen = await render(<PullRequestListGhost ariaLabel="Loading issues" />);
  await expect.element(screen.getByRole("status", { name: "Loading issues" })).toBeInTheDocument();
});
