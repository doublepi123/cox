import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { render } from "../../test/render";
import { BranchToolbar } from "./BranchToolbar";

vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProject: () => ({ workspaceRoot: "/scratch", trackedFolders: [] }),
  useThreadShellsForProjectRefs: () => [],
}));
vi.mock("../worktreeRepositoryChoiceStore", async (original) => ({
  ...(await original<typeof import("../worktreeRepositoryChoiceStore")>()),
  useWorktreeBaseBranch: () => null,
}));

it("shows Current checkout in the thread panel when a worktree cannot be created", async () => {
  await using screen = await render(
    <BranchToolbar
      layout="panel"
      panelSection="workspace"
      environmentId={EnvironmentId.make("local")}
      threadId={ThreadId.make("draft")}
      projectId={ProjectId.make("scratch")}
      worktreePath={null}
      isServerThread={false}
      showGitControls={false}
      envMode="worktree"
      envLocked={false}
      startFromOrigin={false}
      onEnvModeChange={() => {}}
      onStartFromOriginChange={() => {}}
    />,
  );
  await expect.element(screen.getByText("Current checkout", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Run context/ })).not.toBeInTheDocument();
  await expect.element(screen.getByText("New worktree", { exact: true })).not.toBeInTheDocument();
});

it("uses the project branch as the base when a draft forces a new worktree", async () => {
  const draftId = DraftId.make("forced-worktree-draft");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(EnvironmentId.make("local"), ProjectId.make("scratch")),
    draftId,
    { branch: "feature", worktreePath: "/scratch/existing", envMode: "worktree" },
  );
  using _cleanup = {
    [Symbol.dispose]: () => store.clearDraftThread(draftId),
  };

  await using screen = await render(
    <BranchToolbar
      layout="panel"
      environmentId={EnvironmentId.make("local")}
      threadId={ThreadId.make(draftId)}
      projectId={ProjectId.make("scratch")}
      worktreePath="/scratch/existing"
      isServerThread={false}
      showGitControls
      forceNewWorktree
      envMode="local"
      envLocked={false}
      draftId={draftId}
      startFromOrigin={false}
      onEnvModeChange={() => {}}
      onStartFromOriginChange={() => {}}
    />,
  );

  await expect
    .element(screen.getByRole("combobox", { name: "Branch: From feature" }))
    .toBeVisible();
});
