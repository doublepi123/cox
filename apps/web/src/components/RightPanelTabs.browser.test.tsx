import "~/index.css";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import { RightPanelTabs, type RightPanelTabsProps } from "./RightPanelTabs";
import { dismissContextMenu, showContextMenuFallback } from "~/contextMenuFallback";
import type { RightPanelSurface } from "~/rightPanelStore";

const noop = () => {};
const tabs = (available: boolean, props: Partial<RightPanelTabsProps> = {}) => (
  <RightPanelTabs
    mode="embedded"
    open
    keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
    getShortcutContext={() => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    })}
    surfaces={[]}
    environmentId={null}
    activeSurfaceId={null}
    pendingSurfaceIds={new Set()}
    previewSessions={{}}
    terminalLabelsById={new Map()}
    onActivate={noop}
    onCloseSurface={noop}
    onCloseSelectedSurfaces={noop}
    onCloseOtherSurfaces={noop}
    onCloseSurfacesToRight={noop}
    onCloseAllSurfaces={noop}
    onCopyFilePath={noop}
    onAddBrowser={noop}
    onAddBrowserInProfile={noop}
    onAddTerminal={noop}
    onAddDiff={noop}
    onAddFiles={noop}
    onAddPullRequest={noop}
    onAddPullRequests={noop}
    onAddSideChat={noop}
    browserAvailable={false}
    terminalAvailable={false}
    diffAvailable={false}
    filesAvailable={false}
    pullRequestAvailable={false}
    pullRequestsAvailable={false}
    sideChatAvailable={available}
    {...props}
  >
    {null}
  </RightPanelTabs>
);

it("keeps phone launch targets large and explains unavailable Git tools without hover", async () => {
  await page.viewport(320, 740);
  try {
    const onAddFiles = vi.fn();
    await using screen = await render(tabs(false, { filesAvailable: true, onAddFiles }));
    const files = screen.getByRole("button", { name: "Files", exact: true });
    await expect.element(files).toBeVisible();
    expect(files.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    await expect.element(screen.getByText("Available for Git repositories.")).toBeVisible();
    await files.click();
    expect(onAddFiles).toHaveBeenCalledOnce();
  } finally {
    await page.viewport(1200, 700);
  }
});

it("closes the add menu and releases Mod+T when no surface can be added", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const press = async () => {
    const event = new KeyboardEvent("keydown", {
      key: "t",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(() => document.body.dispatchEvent(event));
    return event.defaultPrevented;
  };
  await using screen = await render(tabs(true));
  const addButton = screen.getByRole("button", { name: "Add panel surface" });
  await expect.element(addButton).toBeVisible();
  expect(await press()).toBe(true);
  await expect.element(page.getByRole("menu")).toBeVisible();
  await screen.rerender(tabs(false));
  await expect.element(addButton).not.toBeInTheDocument();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  expect(await press()).toBe(false);
});

it("keeps launcher shortcuts inactive behind a fallback context menu", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const onAddFiles = vi.fn();
  await using _screen = await render(tabs(false, { filesAvailable: true, onAddFiles }));
  const menu = showContextMenuFallback([{ id: "pin", label: "Pin thread" }]);
  try {
    await expect.element(page.getByRole("menuitem", { name: "Pin thread" })).toBeVisible();
    await userEvent.keyboard("f");
    const shortcut = new KeyboardEvent("keydown", {
      key: "t",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(() => document.body.dispatchEvent(shortcut));
    expect(shortcut.defaultPrevented).toBe(false);
    expect(onAddFiles).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await expect(menu).resolves.toBeNull();
    await userEvent.keyboard("f");
    expect(onAddFiles).toHaveBeenCalledOnce();
  } finally {
    dismissContextMenu();
  }
});

it("keeps keyboard focus inside the Add menu on a second Mod+T", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const onAddFiles = vi.fn();
  await using _screen = await render(tabs(false, { filesAvailable: true, onAddFiles }));
  const press = async () => {
    const event = new KeyboardEvent("keydown", {
      key: "t",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(() => document.body.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
  };
  const menu = page.getByRole("menu");
  await press();
  await expect.element(menu).toBeVisible();
  await vi.waitFor(() => expect(menu.element().contains(document.activeElement)).toBe(true));
  await press();
  expect(menu.element().contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("f");
  expect(onAddFiles).toHaveBeenCalledOnce();
  await expect.element(menu).not.toBeInTheDocument();
});

it("releases letter shortcuts as the empty panel closes", async () => {
  const onAddFiles = vi.fn();
  const panel = (open: boolean) =>
    tabs(false, { mode: "inline", open, filesAvailable: true, onAddFiles });
  await using screen = await render(panel(true));
  await userEvent.keyboard("f");
  expect(onAddFiles).toHaveBeenCalledOnce();
  await screen.rerender(panel(false));
  await userEvent.keyboard("f");
  expect(onAddFiles).toHaveBeenCalledOnce();
  expect(screen.container.querySelector("[data-surface-launcher-keys]")).toBeNull();
});

it("shows scroll arrows only when the panel tabs and add button cannot fit", async () => {
  const diff: RightPanelSurface = { id: "diff", kind: "diff" };
  const files: RightPanelSurface[] = ["architecture", "configuration", "implementation"].map(
    (section) => ({
      id: `file:${section}`,
      kind: "file",
      relativePath: `workspace-${section}-notes.txt`,
      revealLine: null,
      revealRequestId: 0,
    }),
  );
  const container = document.createElement("div");
  container.style.cssText = "width: 320px; height: 200px; display: flex";
  await using screen = await render(
    tabs(false, { surfaces: [diff, ...files], activeSurfaceId: diff.id, filesAvailable: true }),
    { container },
  );
  const arrows = screen.getByRole("group", { name: "Scroll panel tabs" });
  const addButton = screen.getByRole("button", { name: "Add panel surface" }).element();
  const viewport = screen.container.querySelector<HTMLElement>(
    '[data-slot="scroll-area-viewport"]',
  )!;
  await expect.element(arrows).toBeVisible();

  const stripWidth =
    arrows.element().getBoundingClientRect().right - viewport.getBoundingClientRect().left;
  const fitWidth = container.clientWidth + viewport.scrollWidth - stripWidth;
  container.style.width = `${fitWidth + 3}px`;
  await expect.element(arrows).not.toBeInTheDocument();

  const visibleBounds = viewport.getBoundingClientRect();
  for (const element of [...viewport.querySelectorAll("[data-active-tab]"), addButton]) {
    const bounds = element.getBoundingClientRect();
    expect(bounds.left).toBeGreaterThanOrEqual(visibleBounds.left);
    expect(bounds.right).toBeLessThanOrEqual(visibleBounds.right);
  }

  container.style.width = `${fitWidth - 3}px`;
  await expect.element(arrows).toBeVisible();
  container.style.width = `${fitWidth + 3}px`;
  await expect.element(arrows).not.toBeInTheDocument();
});

it("activates a right-panel tab from its padding without activating its close button", async () => {
  const diff: RightPanelSurface = { id: "diff", kind: "diff" };
  const files: RightPanelSurface = { id: "files", kind: "files" };
  const activate = vi.fn();
  const close = vi.fn();
  await using screen = await render(
    tabs(false, {
      surfaces: [diff, files],
      activeSurfaceId: diff.id,
      onActivate: activate,
      onCloseSurface: close,
    }),
  );
  const tab = screen
    .getByRole("button", { name: "Files", exact: true })
    .element()
    .closest("[data-active-tab]");
  if (!tab) throw new Error("Files tab is missing");
  await userEvent.click(tab, { position: { x: tab.getBoundingClientRect().width - 2, y: 1 } });
  expect(activate).toHaveBeenCalledExactlyOnceWith(files);
  await screen.getByRole("button", { name: "Close Files" }).click();
  expect(close).toHaveBeenCalledExactlyOnceWith(files);
  expect(activate).toHaveBeenCalledOnce();
});

it("cancels a tab drag when the thread changes before pointer release", async () => {
  const surfaces: RightPanelSurface[] = [
    { id: "diff", kind: "diff" },
    { id: "files", kind: "files" },
    { id: "pull-requests", kind: "pull-requests" },
  ];
  const firstMove = vi.fn();
  const nextMove = vi.fn();
  await using screen = await render(
    tabs(false, {
      surfaces,
      activeSurfaceId: "diff",
      selectionScope: "first",
      onMoveSurfaces: firstMove,
    }),
  );
  const diff = screen.getByRole("button", { name: "Diff", exact: true });
  const files = screen.getByRole("button", { name: "Files", exact: true });
  const requests = screen.getByRole("button", { name: "Pull requests", exact: true });
  await userEvent.click(files, { modifiers: ["Shift"] });
  await expect.element(diff).toHaveAttribute("aria-pressed", "true");
  await userEvent.hover(files);
  await commands.pointerDown();
  try {
    await userEvent.hover(files, { position: { x: 1, y: 5 } });
    await userEvent.hover(requests, { force: true });
    await vi.waitFor(() => {
      expect(getComputedStyle(files.element().closest("[data-selected-tab]")!).transform).not.toBe(
        "none",
      );
    });
    await screen.rerender(
      tabs(false, {
        surfaces,
        activeSurfaceId: "diff",
        selectionScope: "next",
        onMoveSurfaces: nextMove,
      }),
    );
  } finally {
    await commands.pointerUp();
  }
  expect(firstMove).not.toHaveBeenCalled();
  expect(nextMove).not.toHaveBeenCalled();
});

it("drags a Shift-clicked range and closes it from a selected tab's menu", async () => {
  const DIFF_SURFACE: RightPanelSurface = { id: "diff", kind: "diff" };
  const files: RightPanelSurface = { id: "files", kind: "files" };
  const linkedItems: RightPanelSurface = { id: "pull-requests", kind: "pull-requests" };
  const onMoveSurfaces = vi.fn();
  const onCloseSelectedSurfaces = vi.fn();
  await using screen = await render(
    tabs(false, {
      surfaces: [DIFF_SURFACE, files, linkedItems],
      activeSurfaceId: "diff",
      onMoveSurfaces,
      onCloseSelectedSurfaces,
    }),
  );
  const diffTab = screen.getByRole("button", { name: "Diff", exact: true });
  const filesTab = screen.getByRole("button", { name: "Files", exact: true });
  const linkedItemsTab = screen.getByRole("button", { name: "Pull requests", exact: true });

  await userEvent.click(linkedItemsTab, { modifiers: ["Shift"] });
  await expect.element(filesTab).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(filesTab).toHaveAttribute("aria-pressed", "false");

  await userEvent.click(filesTab, { modifiers: ["Shift"] });
  await expect.element(diffTab).toHaveAttribute("aria-pressed", "true");
  await expect.element(filesTab).toHaveAttribute("aria-pressed", "true");
  await expect.element(linkedItemsTab).toHaveAttribute("aria-pressed", "false");

  await userEvent.hover(filesTab);
  await commands.pointerDown();
  try {
    await userEvent.hover(filesTab, { position: { x: 1, y: 5 } });
    await userEvent.hover(linkedItemsTab, { force: true });
    await vi.waitFor(() => {
      const dragged = getComputedStyle(filesTab.element().closest("[data-selected-tab]")!);
      const peer = getComputedStyle(diffTab.element().closest("[data-selected-tab]")!);
      expect(dragged.transform).not.toBe("none");
      expect(peer.transform).toBe(dragged.transform);
    });
  } finally {
    await commands.pointerUp();
  }
  expect(onMoveSurfaces).toHaveBeenCalledExactlyOnceWith(["diff", "files"], "pull-requests");

  await userEvent.click(diffTab, { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Close selected tabs" }));
  expect(onCloseSelectedSurfaces).toHaveBeenCalledExactlyOnceWith([DIFF_SURFACE, files]);
});

it("names the Open a surface list and its unavailable rows for screen readers", async () => {
  await using screen = await render(tabs(false, { filesAvailable: true }));
  const launcher = screen.getByRole("group", { name: "Open a surface" });
  await expect.element(launcher).toBeVisible();
  await expect
    .element(launcher.getByRole("button", { name: /Terminal/ }))
    .toHaveAttribute("aria-disabled", "true");
});

// regression: #19079
it("closes the tab even when the pointer moves past the drag threshold", async () => {
  const DIFF_SURFACE: RightPanelSurface = { id: "diff", kind: "diff" };
  const FILES_SURFACE: RightPanelSurface = { id: "files", kind: "files" };
  const onCloseSurface = vi.fn();
  const onMoveSurfaces = vi.fn();
  await using screen = await render(
    tabs(false, {
      surfaces: [DIFF_SURFACE, FILES_SURFACE],
      activeSurfaceId: DIFF_SURFACE.id,
      onCloseSurface,
      onMoveSurfaces,
    }),
  );
  const close = screen.getByRole("button", { name: "Close Diff" }).element();
  const pointer = (type: string, clientX: number) =>
    close.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerType: "mouse",
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
      }),
    );
  await act(() => {
    pointer("pointerdown", 100);
    pointer("pointermove", 20);
    pointer("pointerup", 20);
    close.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(onMoveSurfaces).not.toHaveBeenCalled();
  expect(onCloseSurface).toHaveBeenCalledExactlyOnceWith(DIFF_SURFACE);
});
