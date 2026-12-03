import { EnvironmentId, ProjectId, type PullRequestSummary } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const known = vi.hoisted(
  () =>
    ({
      provider: "github",
      projectId: "project",
      repository: "owner/repo",
      number: 1,
      title: "Known title",
      url: "https://github.com/owner/repo/pull/1",
      state: "open",
      headBranch: "feature",
      baseBranch: "main",
      updatedAt: "2026-09-01T00:00:00Z",
    }) as PullRequestSummary,
);
const state = vi.hoisted(() => ({
  restoredPreview: null as unknown,
  activity: null as unknown,
  activityAtom: {},
  readPreview: vi.fn(),
}));
vi.mock("~/state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.readPreview }));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) => ({
    data: atom === state.activityAtom ? state.activity : state.restoredPreview,
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: atom !== null,
    isSuccess: false,
    refresh: () => undefined,
  })) as never,
}));
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      activity: () => state.activityAtom,
    } as never,
    useSharedPullRequestSummary: (() => known) as never,
  };
});

import { setLanguagePreference } from "~/i18n";
import { startDeferredChangeRequestLinkOpen } from "~/lib/openPullRequestLink";
import { act, render } from "../../../test/render";
import { PullRequestLinkPreview } from "./PullRequestLinkPreview";

function renderPreview(url = known.url) {
  return render(
    <PullRequestLinkPreview
      link={<a href={url}>#1</a>}
      originalUrl={url}
      target={{
        environmentId: EnvironmentId.make("environment"),
        input: { projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 },
      }}
    />,
  );
}

it("shows the linked comment without breaking apart inline formatting", async () => {
  const url = known.url + "#issuecomment-7";
  state.restoredPreview = null;
  state.activity = {
    comments: [
      { url: known.url + "#issuecomment-6", body: "Other comment" },
      {
        url,
        body: "Please re**start** the job.\n\nLinux![passing](https://example.com/linux.svg)Windows",
      },
    ],
    reviewThreads: [],
  };
  try {
    await using screen = await renderPreview(url);
    await userEvent.hover(screen.getByRole("link"));
    await expect.element(page.getByText("Please restart the job. Linux Windows")).toBeVisible();
    expect(page.getByText("Other comment").query()).toBeNull();
  } finally {
    state.activity = null;
  }
});

it("keeps a refreshing preview's state and title over an older known summary", async () => {
  state.restoredPreview = {
    projectId: "project",
    repository: "owner/repo",
    number: 1,
    title: "Renamed title",
    url: known.url,
    author: { login: "octocat" },
    state: "closed",
    isDraft: false,
    createdAt: "2026-08-01T00:00:00Z",
  };
  await using screen = await renderPreview();

  await userEvent.hover(screen.getByRole("link"));

  await expect.element(page.getByText("Renamed title")).toBeVisible();
  await expect.element(page.getByText("Closed", { exact: true })).toBeVisible();
  expect(page.getByText("Known title").query()).toBeNull();
});

it("shows the known summary while the preview loads", async () => {
  state.restoredPreview = null;
  await using screen = await render(
    <PullRequestLinkPreview
      link={<a href={known.url}>#1</a>}
      originalUrl={known.url}
      target={{
        environmentId: EnvironmentId.make("environment"),
        input: { projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 },
      }}
    />,
  );

  await userEvent.hover(screen.getByRole("link"));

  await expect.element(page.getByText("Known title")).toBeVisible();
});

it("shows when a pull request was opened in the active language", async () => {
  state.restoredPreview = {
    projectId: "project",
    repository: "owner/repo",
    number: 1,
    title: "Renamed title",
    url: known.url,
    author: { login: "octocat" },
    state: "open",
    isDraft: false,
    createdAt: "2026-08-01T00:00:00Z",
  };
  setLanguagePreference("zh");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  using _now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-08-03T00:00:00Z"));
  await using screen = await renderPreview();

  await userEvent.hover(screen.getByRole("link"));

  await expect.element(page.getByText("2天前开启", { exact: true })).toBeVisible();
  expect(page.getByText(/\bopened\b/i).query()).toBeNull();
});

it.each([false, true])(
  "applies a resolved reference only while its click is current (%s)",
  async (superseded) => {
    let resolve!: (result: { readonly _tag: "Success"; readonly value: typeof known }) => void;
    const pending = new Promise<unknown>((done) => {
      resolve = done;
    });
    state.readPreview.mockReset().mockReturnValue(pending);
    const opened = vi.fn(() => true);
    await using screen = await render(
      <>
        <PullRequestLinkPreview
          link={<a href={known.url}>Slow reference</a>}
          originalUrl={known.url}
          target={{
            environmentId: EnvironmentId.make("environment"),
            input: { projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 },
          }}
          confirmBeforeOpen
          startOpen={() => startDeferredChangeRequestLinkOpen()}
          onOpenPullRequest={opened}
        />
        <button onClick={() => startDeferredChangeRequestLinkOpen()}>New selection</button>
      </>,
    );
    await userEvent.click(screen.getByRole("link", { name: "Slow reference" }));
    expect(state.readPreview).toHaveBeenCalledOnce();
    if (superseded) await userEvent.click(screen.getByRole("button", { name: "New selection" }));
    await act(async () => resolve({ _tag: "Success", value: known }));
    expect(opened).toHaveBeenCalledTimes(superseded ? 0 : 1);
  },
);
