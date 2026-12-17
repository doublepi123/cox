import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestDetail,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { RightPanelSheet } from "../RightPanelSheet";
import { PullRequestTitleEditor } from "./PullRequestTitleEditor";

const update = vi.hoisted(() => vi.fn());
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => update }));
vi.mock("~/state/pullRequests", () => ({ pullRequestEnvironment: { update: {} } }));

const detail: PullRequestDetail = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [],
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: false,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: true, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: false,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

it("Escape cancels the title edit without closing the right panel sheet", async () => {
  const onCloseSheet = vi.fn();
  await using _screen = await render(
    <RightPanelSheet animationDurationMs={0} open onClose={onCloseSheet}>
      <PullRequestTitleEditor
        environmentId={EnvironmentId.make("environment")}
        reference={{ projectId: detail.projectId, repository: "owner/repo", number: 1 }}
        pullRequestKey="owner/repo#1"
        detail={detail}
        canWriteSourceControl
        onSaved={() => {}}
      />
    </RightPanelSheet>,
  );
  const edit = page.getByRole("button", { name: "Edit title" });
  const input = page.getByRole("textbox", { name: "Pull request title" });
  await act(() => (edit.element() as HTMLElement).click());
  await expect.element(input).toHaveFocus();
  const cancel = page.getByRole("button", { name: "Cancel" });

  for (const [target, key] of [
    [false, "Escape"],
    [true, "Enter"],
    [true, "Escape"],
  ] as const) {
    if (target) {
      await userEvent.keyboard("{Tab}");
      await expect.element(cancel).toHaveFocus();
    }
    await userEvent.keyboard(`{${key}}`);
    await expect.element(input).not.toBeInTheDocument();
    expect(onCloseSheet).not.toHaveBeenCalled();
    await expect.element(edit).toHaveFocus();
    if (!target || key === "Enter") {
      await userEvent.keyboard("{Enter}");
      await expect.element(input).toHaveFocus();
    }
  }
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(onCloseSheet).toHaveBeenCalledTimes(1));
});

it("returns focus to Edit title after blank, unchanged, and successful submissions", async () => {
  update.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  const onSaved = vi.fn();
  await using _screen = await render(
    <PullRequestTitleEditor
      environmentId={EnvironmentId.make("environment")}
      reference={{ projectId: detail.projectId, repository: "owner/repo", number: 1 }}
      pullRequestKey="owner/repo#1"
      detail={detail}
      canWriteSourceControl
      onSaved={onSaved}
    />,
  );
  const edit = page.getByRole("button", { name: "Edit title" });
  const input = page.getByRole("textbox", { name: "Pull request title" });
  for (const title of [null, "", "Renamed pull request"]) {
    await act(() => (edit.element() as HTMLElement).click());
    await expect.element(input).toHaveFocus();
    if (title !== null) {
      await userEvent.clear(input);
      if (title) await userEvent.type(input, title);
    }
    await userEvent.keyboard("{Enter}");
    await expect.element(input).not.toBeInTheDocument();
    await expect.element(edit).toHaveFocus();
  }
  expect(update).toHaveBeenCalledOnce();
  expect(onSaved).toHaveBeenCalledOnce();
});

it("wraps a long title to two lines instead of cutting it to one", async () => {
  const title = "Make the pull request header readable when the title is far too long for one line";
  await using screen = await render(
    <div style={{ width: 320 }}>
      <PullRequestTitleEditor
        environmentId={EnvironmentId.make("environment")}
        reference={{ projectId: detail.projectId, repository: "owner/repo", number: 1 }}
        pullRequestKey="owner/repo#1"
        detail={{ ...detail, title }}
        canWriteSourceControl
        onSaved={() => {}}
      />
    </div>,
  );
  const heading = screen.getByRole("heading", { level: 1, name: title });
  await expect.element(heading).toBeVisible();
  const element = heading.element() as HTMLElement;
  const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
  expect(element.clientHeight).toBeGreaterThan(lineHeight * 1.5);
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
});
