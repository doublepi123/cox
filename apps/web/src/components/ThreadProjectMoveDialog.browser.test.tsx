import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

vi.mock("~/state/filesystem", () => ({
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
  filesystemEnvironment: { browse: () => "workspace-browser-query" },
}));
vi.mock("~/state/query", async (original) => ({
  ...(await original<typeof import("~/state/query")>()),
  useEnvironmentQuery: () => ({
    data: { parentPath: "/work", entries: [{ name: "recovered", fullPath: "/work/recovered" }] },
    error: null,
    isPending: false,
  }),
}));

const state = vi.hoisted(() => ({ move: vi.fn(), recover: vi.fn() }));
const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
vi.mock(
  "~/state/entities",
  () =>
    ({
      readThreadShell: () => ({
        id: "thread",
        projectId: "project-a",
      }),
      useThreadShell: () => ({ title: "Move this thread" }),
      useProjects: () => [
        {
          id: "project-a",
          environmentId: "environment",
          title: "Source",
          workspaceRoot: "/work/source",
          projectIcon: { kind: "monogram", text: "SO", color: "blue" },
        },
        {
          id: "project-b",
          environmentId: "environment",
          title: "Target",
          workspaceRoot: "/work/target",
          projectIcon: { kind: "monogram", text: "TA", color: "green" },
        },
      ],
    }) as never,
);
vi.mock(
  "~/state/threads",
  () =>
    ({
      threadEnvironment: { moveToProject: "move-to-project", moveWorkspace: "move-workspace" },
    }) as never,
);
vi.mock(
  "~/state/use-orchestration-command",
  () =>
    ({
      useOrchestrationCommand: (command: string) =>
        command === "move-workspace" ? state.recover : state.move,
    }) as never,
);

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { act, render } from "../../test/render";
import {
  openThreadProjectMoveDialog,
  ThreadProjectMoveDialogHost,
} from "./ThreadProjectMoveDialog";

it("searches for a target project and moves only the conversation", async () => {
  state.move.mockResolvedValue(AsyncResult.success({ sequence: 1 }));
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadProjectMoveDialogHost />
    </RegistryContext.Provider>,
  );
  await act(() => openThreadProjectMoveDialog(threadRef));

  await expect.element(page.getByText("Target", { exact: true })).toBeVisible();
  expect(page.getByRole("button", { name: "Source /work/source" })).not.toBeInTheDocument();
  await page.getByRole("textbox", { name: "Search projects" }).fill("target");
  await page.getByRole("button", { name: "Target /work/target" }).click();

  expect(state.move).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: {
      threadId: threadRef.threadId,
      projectId: ProjectId.make("project-b"),
      expectedProjectId: ProjectId.make("project-a"),
    },
  });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("lets a missing workspace be replaced without moving the project", async () => {
  let settle!: (value: ReturnType<typeof AsyncResult.success>) => void;
  state.recover.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadProjectMoveDialogHost />
    </RegistryContext.Provider>,
  );
  await act(() =>
    openThreadProjectMoveDialog(threadRef, {
      missingPath: "/work/source",
      canReplaceProjectFolder: true,
    }),
  );
  const folder = page.getByRole("textbox", { name: "Workspace folder" });
  await page.getByRole("button", { name: "Browse folders" }).click();
  await page.getByRole("button", { name: "recovered", exact: true }).click();
  await expect.element(folder).toHaveValue("/work/recovered");
  const useFolder = page.getByRole("button", { name: "Use folder for this thread" });
  await useFolder.click();
  await expect.element(useFolder).toBeDisabled();
  expect(state.recover).toHaveBeenCalledOnce();
  expect(state.recover).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId, target: { type: "directory", path: "/work/recovered" } },
  });
  await act(() =>
    settle(AsyncResult.success({ projectId: ProjectId.make("project-a"), cwd: "/work/recovered" })),
  );
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("does not offer to leave the project while recovering a side chat", async () => {
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadProjectMoveDialogHost />
    </RegistryContext.Provider>,
  );
  await act(() =>
    openThreadProjectMoveDialog(threadRef, {
      missingPath: "/work/source",
      canReplaceProjectFolder: false,
      canLeaveProject: false,
    }),
  );
  await expect.element(page.getByRole("textbox", { name: "Workspace folder" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "No project" })).not.toBeInTheDocument();
});
