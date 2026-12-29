import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { ComponentProps } from "react";

import "~/index.css";
import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { ThreadPullRequestBadgeControl } from "../ThreadStatusIndicators";
import { InlineButton } from "../ui/button";
import { SortableThreadRow, TopStatusIcon, type SidebarProviderEntry } from "./SidebarThreadRow";

const access = vi.hoisted(() => ({ canOperate: true }));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => access.canOperate,
  readEnvironmentScope: () => access.canOperate,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShell: () => null,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: null })) as never,
}));
vi.mock(import("../../state/terminalSessions"), async (original) => ({
  ...(await original()),
  useThreadRunningTerminalIds: () => [],
}));
vi.mock(import("../../hooks/useSupportsMultiplePullRequests"), () => ({
  useSupportsMultiplePullRequests: () => false,
}));
vi.mock(import("../../lib/openPullRequestLink"), async (original) => ({
  ...(await original()),
  useOpenPrLink: () => vi.fn(),
}));
vi.mock(import("../ThreadStatusIndicators"), async (original) => ({
  ...(await original()),
  useLinkedThreadPullRequest: () => null,
}));

function fixture(variant: "card" | "slim" | "folder" | "folder-multiline") {
  access.canOperate = true;
  const thread = makeThreadFixture({ title: "Pinned thread", runtime: null });
  const props = {
    thread,
    variant,
    variantAction: "settle" as const,
    settlementSupported: true,
    snoozeSupported: false,
    pinningSupported: true,
    isPinned: true,
    dropVerb: null,
    dragOverPinned: false,
    sweepAction: null,
    snoozeWakeLabelText: null,
    wokeAt: null,
    isActive: false,
    isRouteThread: false,
    openPullRequestsInRightPanel: false,
    jumpLabel: null,
    environmentLabel: null,
    environmentMachine: "desktop" as const,
    project: null,
    projectDisplayName: "Project",
    providerEntryByInstanceId: new Map(),
    timestampFormat: "locale" as const,
    onThreadClick: vi.fn(),
    onThreadActivate: vi.fn(),
    onStartRename: vi.fn(),
    onRenameTitleChange: vi.fn(),
    onCommitRename: vi.fn(),
    onCancelRename: vi.fn(),
    isRenaming: false,
    renamingTitle: "",
    onContextMenu: vi.fn(),
    onSettle: vi.fn(),
    onDelete: vi.fn(),
    onActionSweepStart: vi.fn(),
    onUnsettle: vi.fn(),
    onSnooze: vi.fn(),
    onUnsnooze: vi.fn(),
    onUnpin: vi.fn(),
    onAcknowledgeWoke: vi.fn(),
    sortableId: "pinned-row",
    sortableDisabled: true,
    contextDrag: false,
  };
  return {
    props,
    element: (overrides: Partial<ComponentProps<typeof SortableThreadRow>> = {}) => (
      <DndContext>
        <SortableContext items={[props.sortableId]}>
          <ul className="w-80 max-w-full">
            <SortableThreadRow {...props} {...overrides} />
          </ul>
        </SortableContext>
      </DndContext>
    ),
  };
}

it.each(["card", "folder-multiline"] as const)(
  "shows the environment on %s rows",
  async (variant) => {
    const f = fixture(variant);
    await using screen = await render(
      f.element({ environmentLabel: "Desk", thread: { ...f.props.thread, branch: "feature" } }),
    );

    await expect.element(screen.getByText("Desk", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("feature", { exact: true })).not.toBeInTheDocument();
  },
);

it("shows the current provider with the two most recent providers in sidebar rows", async () => {
  const oldest = ProviderInstanceId.make("provider-oldest");
  const previous = ProviderInstanceId.make("provider-previous");
  const recent = ProviderInstanceId.make("provider-recent");
  const current = ProviderInstanceId.make("provider-current");
  const entry = (
    instanceId: ProviderInstanceId,
    displayName: string,
    accentColor: string,
  ): SidebarProviderEntry => ({
    instanceId,
    driverKind: ProviderDriverKind.make("codex"),
    enabled: true,
    displayName,
    accentColor,
    models: [],
  });
  const f = fixture("card");
  const thread = {
    ...f.props.thread,
    modelSelection: { ...f.props.thread.modelSelection, instanceId: current },
    providerInstanceHistory: [oldest, previous, recent],
  };
  const providers = new Map([
    [oldest, entry(oldest, "Oldest", "#101010")],
    [previous, entry(previous, "Previous", "#202020")],
    [recent, entry(recent, "Recent", "#303030")],
    [current, entry(current, "Current", "#404040")],
  ]);
  await using screen = await render(f.element({ thread, providerEntryByInstanceId: providers }));
  expect(screen.container.querySelector('[data-provider-accent-color="#101010"]')).toBeNull();
  expect(screen.container.querySelector('[data-provider-accent-color="#202020"]')).not.toBeNull();
  expect(screen.container.querySelector('[data-provider-accent-color="#303030"]')).not.toBeNull();
  expect(screen.container.querySelector('[data-provider-accent-color="#404040"]')).not.toBeNull();
});

it("renders the pull request number in the compact tabular badge", async () => {
  const url = "https://github.com/acme/demo/pull/124";
  await using screen = await render(
    <ThreadPullRequestBadgeControl
      render={<InlineButton />}
      badge={null}
      environmentId={EnvironmentId.make("environment")}
      projectId={ProjectId.make("project")}
      pullRequests={[]}
      number={124}
      url={url}
      status={null}
      onOpenList={vi.fn()}
      onOpenPullRequest={vi.fn()}
    />,
  );
  const badge = screen.getByRole("link", { name: "PR #124, status pending" });
  await expect.element(badge).toHaveTextContent("124");
  expect(badge.element().querySelector("span")).toHaveClass("contents", "text-xs", "tabular-nums");
  expect(badge.element().querySelector("span span")).toHaveClass("max-w-16", "truncate");
});

it("shows a detached checkout in a configured branch slot", async () => {
  const f = fixture("card");
  await using screen = await render(
    f.element({
      thread: { ...f.props.thread, branch: null, worktreePath: "/worktrees/feature" },
      layout: {
        top: [{ id: "title", form: null, key: "title" }],
        middle: [{ id: "branch", form: null, key: "branch" }],
        bottom: [],
        hidden: [],
        keepLines: [],
      },
    }),
  );
  await expect.element(screen.getByText("Detached HEAD", { exact: true })).toBeVisible();
});

it("reserves card rows at a 20px interface font size", async () => {
  const root = document.documentElement;
  const previousFontSize = root.style.fontSize;
  root.style.fontSize = "20px";
  try {
    const f = fixture("card");
    await using screen = await render(
      f.element({
        environmentLabel: "Desk",
        thread: { ...f.props.thread, branch: "feature" },
      }),
    );
    const row = screen.container.querySelector("li");
    if (row === null) throw new Error("Expected a sidebar row");
    expect(getComputedStyle(row).containIntrinsicSize).toBe("auto 97.5px");
  } finally {
    root.style.fontSize = previousFontSize;
  }
});

it("offers snooze on an active thread in a folder row", async () => {
  const f = fixture("folder");
  await using screen = await render(f.element({ snoozeSupported: true }));
  await userEvent.hover(screen.getByRole("button", { name: /Pinned thread/ }));
  const snooze = screen.getByRole("button", { name: "Snooze thread", exact: true }).element();
  const settle = screen.getByRole("button", { name: "Settle thread", exact: true }).element();
  expect(snooze.getBoundingClientRect().height).toBe(24);
  expect(settle.getBoundingClientRect().height).toBe(24);
});

it("keeps the card rename field within its title row", async () => {
  const f = fixture("card");
  await using screen = await render(f.element({ isRenaming: true, renamingTitle: "Updated" }));
  const rename = screen.getByRole("textbox", { name: "Thread title" });
  await expect.element(rename).toBeVisible();
  const input = rename.element();
  expect(input.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    input.parentElement!.getBoundingClientRect().left,
  );
  await userEvent.keyboard("{Enter}");
  expect(f.props.onCommitRename).toHaveBeenCalledTimes(1);
});

it("does not show pin as a card action", async () => {
  const f = fixture("card");
  await using screen = await render(f.element({ isPinned: false }));
  await expect.element(screen.getByRole("button", { name: /Pinned thread/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Pin thread", exact: true }))
    .not.toBeInTheDocument();
});

describe("pinned sidebar thread actions", () => {
  it.each(["card", "slim", "folder", "folder-multiline"] as const)(
    "keeps unpin without a delete action or interactive pin indicator (%s)",
    async (variant) => {
      const f = fixture(variant);
      await using screen = await render(f.element());
      const row = screen.getByRole("button", { name: /Pinned thread/ });
      await userEvent.hover(row);
      const remove = screen.getByRole("button", { name: "Delete thread", exact: true });
      const unpin = screen.getByRole("button", { name: "Unpin thread", exact: true });
      await expect.element(remove).not.toBeInTheDocument();
      await expect.element(unpin).toBeVisible();
      const indicator = row.element().querySelector('[role="img"][aria-label="Pinned"]');
      expect(indicator).not.toBeNull();
      expect(indicator?.closest("button")).toBeNull();
      await unpin.click();
      expect(f.props.onUnpin).toHaveBeenCalledExactlyOnceWith(
        scopeThreadRef(f.props.thread.environmentId, f.props.thread.id),
      );
      expect(f.props.onDelete).not.toHaveBeenCalled();
      expect(f.props.onThreadClick).not.toHaveBeenCalled();
      expect(f.props.onActionSweepStart).not.toHaveBeenCalled();
    },
  );

  it("keeps unpin usable without a delete action and respects permissions", async () => {
    const f = fixture("card");
    await using screen = await render(
      f.element({ onDelete: undefined, settlementSupported: false }),
    );
    await userEvent.hover(screen.getByRole("button", { name: /Pinned thread/ }));
    await expect
      .element(screen.getByRole("button", { name: "Unpin thread", exact: true }))
      .toBeVisible();
    access.canOperate = false;
    await screen.rerender(f.element({ onDelete: undefined, settlementSupported: false }));
    await expect
      .element(screen.getByRole("button", { name: "Unpin thread", exact: true }))
      .not.toBeInTheDocument();
    expect(f.props.onUnpin).not.toHaveBeenCalled();
  });

  it("keeps the action strip inside a 320px viewport", async () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    await page.viewport(320, 740);
    try {
      const f = fixture("card");
      await using screen = await render(f.element());
      await userEvent.hover(screen.getByRole("button", { name: /Pinned thread/ }));
      const unpin = screen
        .getByRole("button", { name: "Unpin thread", exact: true })
        .element()
        .getBoundingClientRect();
      expect(unpin.right).toBeLessThanOrEqual(320);
      expect(screen.container.scrollWidth).toBeLessThanOrEqual(320);
    } finally {
      await page.viewport(width, height);
    }
  });
});

it("keeps the delete button on the archived shelf", async () => {
  const f = fixture("slim");
  await using screen = await render(
    f.element({
      thread: { ...f.props.thread, settledOverride: "settled" },
      variantAction: "unsettle",
      isPinned: false,
    }),
  );
  await userEvent.hover(screen.getByRole("button", { name: /Pinned thread/ }));
  await screen.getByRole("button", { name: "Delete thread", exact: true }).click();
  expect(f.props.onDelete).toHaveBeenCalledExactlyOnceWith(
    scopeThreadRef(f.props.thread.environmentId, f.props.thread.id),
  );
});

describe("TopStatusIcon", () => {
  it("draws filled and outline status icons at the same size", async () => {
    await using screen = await render(
      <div>
        <TopStatusIcon icon="done" />
        <TopStatusIcon icon="working" />
      </div>,
    );
    const icons = [...screen.container.querySelectorAll("svg")];
    expect(icons).toHaveLength(2);
    for (const icon of icons) {
      expect(icon.getBoundingClientRect().width).toBe(14);
      expect(icon.querySelector("g[transform]")).toBeNull();
    }
  });
});
