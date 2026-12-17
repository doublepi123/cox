import {
  EnvironmentId,
  SourceControlProviderKind,
  ThreadId,
  type VcsStatusResult,
} from "@t3tools/contracts";
import type { RunVcsStackedActionInput } from "@t3tools/client-runtime/state/vcs";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import "../index.css";
import { GitActionsControl } from "./GitActionsControl";

const commit = vi.hoisted(() => ({
  status: undefined as VcsStatusResult | undefined,
  run: vi.fn(),
  publish: vi.fn(),
  open: vi.fn(),
  publishing: false,
  publishProviders: [
    ["github", "GitHub"],
    ["gitlab", "GitLab"],
  ] as Array<[string, string]>,
}));

vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));

vi.mock("../editorPreferences", () => ({ useOpenInPreferredEditor: () => commit.open }));

vi.mock("../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      ...commit.status,
      versionControlSystems: [],
      sourceControlProviders: commit.publishProviders.map(([kind, label]) => ({
        kind: SourceControlProviderKind.make(kind),
        label,
        status: "available",
        version: Option.none(),
        installHint: "Install gh",
        detail: Option.none(),
        auth: {
          status: "authenticated",
          account: Option.none(),
          host: Option.none(),
          detail: Option.none(),
        },
      })),
    },
  }),
}));

vi.mock("../state/sourceControlActions", () => ({
  useGitStackedAction: () => ({ run: commit.run }),
  useSourceControlActionRunning: vi.fn(),
  useVcsInitAction: vi.fn(),
  useVcsPullAction: vi.fn(),
  useSourceControlPublishRepositoryAction: () => ({
    isAllowed: true,
    isPending: commit.publishing,
    run: commit.publish,
  }),
}));

function setup() {
  commit.status = undefined;
  commit.open.mockReset().mockResolvedValue(AsyncResult.success("vscode"));
  commit.publish.mockReset();
  commit.publishing = false;
  commit.publishProviders = [
    ["github", "GitHub"],
    ["gitlab", "GitLab"],
  ];
  commit.run.mockReset();
  commit.run.mockReturnValue(new Promise(() => {}));
}

function publishHarness() {
  setup();
  commit.status = {
    isRepo: true,
    hasPrimaryRemote: false,
    isDefaultRef: true,
    refName: "main",
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
  };
  return () => (
    <GitActionsControl
      threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") }}
      target={{ key: "repo", cwd: "/repo", name: "Repo" }}
      showChanges={false}
    />
  );
}

async function openPublish() {
  await page.getByRole("button", { name: "Git action options" }).click();
  await page.getByRole("menuitem", { name: /Publish repository/ }).click();
  return page.getByRole("dialog", { name: "Publish repository" });
}

it("focuses the repository field after advancing the publish wizard", async () => {
  const ui = publishHarness();
  await using _screen = await render(ui());
  const dialog = await openPublish();
  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  await expect.element(dialog.getByRole("textbox", { name: "Repository" })).toHaveFocus();
});

it("discards a dismissed publish failure after reopening the wizard", async () => {
  const ui = publishHarness();
  let complete = (_value: unknown) => {};
  commit.publish.mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  await using _screen = await render(ui());
  const dialog = await openPublish();
  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Repository" }).fill("demo/repo");
  await dialog.getByRole("button", { name: "Publish", exact: true }).click();
  expect(commit.publish).toHaveBeenCalledOnce();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await act(() => complete(AsyncResult.failure(Cause.fail(new Error("Rejected repository")))));
  await openPublish();
  await dialog.getByRole("button", { name: "Next", exact: true }).click();
  expect(dialog.getByText("Rejected repository").query()).toBeNull();
});

it.each(["steps", "summary"] as const)(
  "keeps publish %s tied to the pending attempt",
  async (check) => {
    const ui = publishHarness();
    let complete = (_value: unknown) => {};
    commit.publish.mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    await using screen = await render(ui());
    const dialog = await openPublish();
    await dialog.getByRole("radio", { name: "GitLab", exact: true }).click();
    await dialog.getByRole("button", { name: "Next", exact: true }).click();
    await dialog.getByRole("textbox", { name: "Repository" }).fill("demo/repo");
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    expect(commit.publish).toHaveBeenCalledWith(expect.objectContaining({ provider: "gitlab" }));
    commit.publishing = true;
    await screen.rerender(ui());
    if (check === "steps") {
      await expect
        .element(dialog.getByRole("button", { name: /^Provider, step 1/ }))
        .toBeDisabled();
    }
    commit.publishProviders = [["github", "GitHub"]];
    await screen.rerender(ui());
    const url = "https://gitlab.invalid/demo/repo";
    await act(() =>
      complete(
        AsyncResult.success({
          repository: { provider: "gitlab", nameWithOwner: "demo/repo", url, sshUrl: url },
          remoteName: "origin",
          remoteUrl: url,
          branch: "main",
          status: "pushed",
        }),
      ),
    );
    await expect.element(dialog.getByRole("button", { name: "Open on GitLab" })).toBeVisible();
  },
);

it("opens the exact filename from the commit dialog", async () => {
  const ui = publishHarness();
  const path = "report.txt:12";
  commit.status = {
    ...commit.status!,
    hasWorkingTreeChanges: true,
    workingTree: {
      rootPath: "/repo",
      files: [{ path, insertions: 1, deletions: 0 }],
      insertions: 1,
      deletions: 0,
    },
  };
  await using screen = await render(ui());
  await screen.getByRole("button", { name: "Git action options" }).click();
  await screen.getByRole("menuitem", { name: "Commit", exact: true }).click();
  await screen.getByRole("button", { name: "Open report.txt:12 in editor" }).click();
  expect(commit.open).toHaveBeenCalledExactlyOnceWith("/repo/report.txt:12", { exactPath: true });
});

it("toggles a file's checkbox from its filename while editing the commit files", async () => {
  const ui = publishHarness();
  commit.open.mockClear();
  commit.status = {
    ...commit.status!,
    hasWorkingTreeChanges: true,
    workingTree: {
      rootPath: "/repo",
      files: [{ path: "notes.md", insertions: 2, deletions: 1 }],
      insertions: 2,
      deletions: 1,
    },
  };
  await using screen = await render(ui());
  await screen.getByRole("button", { name: "Git action options" }).click();
  await screen.getByRole("menuitem", { name: "Commit", exact: true }).click();
  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  const checkbox = screen.getByRole("checkbox", { name: "Include notes.md" });
  await expect.element(checkbox).toBeChecked();
  await screen.getByRole("button", { name: "Include notes.md" }).click();
  await expect.element(checkbox).not.toBeChecked();
  await screen.getByRole("button", { name: "Include notes.md" }).click();
  await expect.element(checkbox).toBeChecked();
  expect(commit.open).not.toHaveBeenCalled();
});

it("binds a confirmed push to the branch shown in the dialog", async () => {
  setup();
  commit.status = {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: true,
    refName: "main",
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
    hasUpstream: true,
    aheadCount: 1,
    behindCount: 0,
    pr: null,
  };
  await using screen = await render(
    <GitActionsControl
      threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") }}
      target={{ key: "repo", cwd: "/repo", name: "Repo" }}
      showChanges={false}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Git action options" }));
  await userEvent.click(screen.getByRole("menuitem", { name: /^Push(?:…| to .*)?$/ }));
  expect(commit.run).not.toHaveBeenCalled();
  const confirm = screen.getByRole("button", { name: /Push to .*main/ });
  await expect.element(confirm).toBeEnabled();
  await act(() => confirm.element().dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(commit.run).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      action: "push",
      expectedBranch: "main",
    }),
  );
});

it("keeps edits to a retry selection when branch status arrives after the failure", async () => {
  setup();
  const status: VcsStatusResult = {
    isRepo: true,
    hasPrimaryRemote: false,
    isDefaultRef: true,
    refName: "main",
    hasWorkingTreeChanges: true,
    workingTree: {
      files: ["include.txt", "later.txt", "also-later.txt"].map((path) => ({
        path,
        insertions: 1,
        deletions: 0,
      })),
      insertions: 3,
      deletions: 0,
    },
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
  } as VcsStatusResult;
  commit.status = status;
  commit.run.mockImplementation(async ({ actionId, onProgress }: RunVcsStackedActionInput) => {
    onProgress?.({
      actionId,
      cwd: "/repo",
      action: "commit",
      kind: "action_failed",
      phase: "commit",
      message: "Commit rejected",
      createdBranch: "feature/retry",
    });
    return AsyncResult.failure(Cause.fail(new Error("Commit rejected")));
  });
  const ui = () => (
    <GitActionsControl
      threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") }}
      target={{ key: "repo", cwd: "/repo", name: "Repo" }}
      showChanges={false}
    />
  );
  await using screen = await render(ui());
  const openCommit = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Git action options" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Commit", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
  };
  // The dialog lists one unlabeled checkbox per changed file, in the status order.
  const fileCheckbox = (index: number) => screen.getByRole("checkbox").nth(index);
  await openCommit();
  await userEvent.click(fileCheckbox(1));
  await act(() => {
    screen
      .getByRole("button", { name: "Commit on new branch", exact: true })
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(commit.run).toHaveBeenCalledOnce();

  await openCommit();
  await userEvent.click(fileCheckbox(2));
  commit.status = { ...status, refName: "feature/retry", isDefaultRef: false } as VcsStatusResult;
  await screen.rerender(ui());

  await expect.element(fileCheckbox(1)).not.toBeChecked();
  await expect.element(fileCheckbox(2)).not.toBeChecked();
});
