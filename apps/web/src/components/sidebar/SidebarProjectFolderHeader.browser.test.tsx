import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarProjectFolderHeader } from "./SidebarProjectFolderHeader";

function folder(name: string): SidebarProjectSnapshot {
  const project = {
    id: ProjectId.make(name),
    environmentId: EnvironmentId.make("local"),
    title: name,
    workspaceRoot: `/projects/${name}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
  return {
    ...project,
    projectKey: `local:${project.workspaceRoot}`,
    displayName: name,
    groupedProjectCount: 1,
    environmentPresence: "local-only",
    allRemoteMembersAreDesktopLocal: false,
    allRemoteMembersAreWsl: false,
    memberProjects: [
      { ...project, physicalProjectKey: `local:${project.workspaceRoot}`, environmentLabel: null },
    ],
    memberProjectRefs: [{ environmentId: project.environmentId, projectId: project.id }],
    remoteEnvironmentLabels: [],
    pinned: false,
    archived: false,
  };
}

const noop = () => {};

it("shows the full project folder name on hover only when it is cut off", async () => {
  const longName = "a-project-folder-name-that-is-much-too-long-for-the-sidebar";
  await using screen = await render(
    <SharedTooltipProvider>
      <ul style={{ width: 240 }}>
        {[folder("short"), folder(longName)].map((group) => (
          <SidebarProjectFolderHeader
            key={group.projectKey}
            group={group}
            collapsed={false}
            hiddenThreads={[]}
            onDragProject={undefined}
            draggedProject={undefined}
            onDropProject={noop}
            onToggle={noop}
            onNewThread={noop}
            onContextMenu={noop}
          />
        ))}
      </ul>
    </SharedTooltipProvider>,
  );
  const popupWith = (text: string) =>
    Array.from(document.querySelectorAll('[data-slot="tooltip-popup"]')).some(
      (element) => element.textContent === text,
    );

  await userEvent.hover(screen.getByText("short", { exact: true }));
  await expect.poll(() => popupWith("short"), { timeout: 1000 }).toBe(false);
  await userEvent.hover(screen.getByText(longName, { exact: true }));
  await expect.poll(() => popupWith(longName), { timeout: 3000 }).toBe(true);
  await userEvent.hover(screen.getByText("short", { exact: true }));
  await expect.poll(() => popupWith(longName)).toBe(false);
  expect(popupWith("short")).toBe(false);
});
