import { useState, type ReactNode } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../../test/render";
import { getWorkspaceFocusRequestVersion, startWorkspaceFocus } from "../../lib/workspaceFocus";
import { PopoverCreateHandle } from "../ui/popover";
import { PanelLayoutControls, WorkspaceTitlebarControls } from "./PanelLayoutControls";

const threadPanelPopoverHandle = PopoverCreateHandle();

function Controls({
  browserAvailable = false,
  browserOpen = false,
  browserOpening = false,
  onToggleBrowser,
  compactMenuItems = null,
}: {
  browserAvailable?: boolean;
  browserOpen?: boolean;
  browserOpening?: boolean;
  onToggleBrowser?: () => void;
  compactMenuItems?: ReactNode;
} = {}) {
  return (
    <div className="fixed top-0 right-0 h-13">
      <PanelLayoutControls
        terminalAvailable
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={false}
        threadPanelPresentation="popover"
        threadPanelPopoverHandle={threadPanelPopoverHandle}
        threadPanelShortcutLabel={null}
        rightPanelAvailable
        rightPanelOpen={false}
        rightPanelShortcutLabel={null}
        browserAvailable={browserAvailable}
        browserOpen={browserOpen}
        browserOpening={browserOpening}
        onToggleBrowser={onToggleBrowser}
        compactMenuItems={compactMenuItems}
        onToggleTerminal={vi.fn()}
        onToggleThreadPanel={vi.fn()}
        onToggleRightPanel={vi.fn()}
      />
    </div>
  );
}

describe("panel layout controls", () => {
  it("keeps floating header controls below the status bar", async () => {
    document.documentElement.style.setProperty("--cox-safe-top", "59px");
    try {
      await using screen = await render(
        <>
          <div
            data-sidebar-control
            className="fixed top-[var(--workspace-fixed-controls-top)] h-[var(--workspace-topbar-height)]"
          />
          <WorkspaceTitlebarControls
            showMaximizeControl={false}
            rightPanelOpen={false}
            animationsActive={false}
            maximized={false}
            onToggleMaximized={vi.fn()}
          >
            <button type="button">Panels</button>
          </WorkspaceTitlebarControls>
        </>,
        { router: false },
      );
      for (const selector of ["[data-workspace-titlebar-controls]", "[data-sidebar-control]"]) {
        const bar = screen.container.querySelector(selector);
        expect(bar?.getBoundingClientRect().top).toBeGreaterThanOrEqual(59);
      }
    } finally {
      document.documentElement.style.removeProperty("--cox-safe-top");
    }
  });

  it.each([320, 640])("offers reachable panel actions in Tools at %ipx", async (width) => {
    await page.viewport(width, 740);
    await using screen = await render(<Controls />, { router: false });
    const tools = screen.getByRole("button", { name: "Tools", exact: true });
    await tools.click();
    for (const name of ["Thread details", "Terminal", "Right panel"]) {
      const item = page.getByRole("menuitemcheckbox", { name, exact: true });
      await expect.element(item).toBeVisible();
      const box = item.element().getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await userEvent.keyboard("{Escape}");
    await expect.element(tools).toHaveFocus();
  });

  it("offers a pressed browser menu checkbox before compact items with a 44px target at 390px", async () => {
    await page.viewport(390, 740);
    const onToggleBrowser = vi.fn();
    await using screen = await render(
      <Controls
        browserAvailable
        browserOpen
        onToggleBrowser={onToggleBrowser}
        compactMenuItems={
          <div role="menuitem" aria-label="Project knowledge">
            Project knowledge
          </div>
        }
      />,
      { router: false },
    );
    await screen.getByRole("button", { name: "Tools", exact: true }).click();
    const browserItem = page.getByRole("menuitemcheckbox", { name: "Browser", exact: true });
    const knowledgeItem = page.getByRole("menuitem", {
      name: "Project knowledge",
      exact: true,
    });
    await expect.element(browserItem).toBeVisible();
    await expect.element(knowledgeItem).toBeVisible();
    const box = browserItem.element().getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(390);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(browserItem.element().querySelector("svg")).not.toBeNull();
    expect(
      browserItem.element().compareDocumentPosition(knowledgeItem.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect.element(browserItem).toHaveAttribute("aria-checked", "true");
    await browserItem.click();
    expect(onToggleBrowser).toHaveBeenCalledTimes(1);
  });

  it("disables the compact browser item while opening", async () => {
    await page.viewport(390, 740);
    const onToggleBrowser = vi.fn();
    await using screen = await render(
      <Controls browserAvailable browserOpening onToggleBrowser={onToggleBrowser} />,
      { router: false },
    );
    await screen.getByRole("button", { name: "Tools", exact: true }).click();
    const browserItem = page.getByRole("menuitemcheckbox", { name: "Browser", exact: true });
    await expect.element(browserItem).toBeVisible();
    await expect.element(browserItem).toHaveAttribute("aria-busy", "true");
    await expect.element(browserItem).toHaveAttribute("aria-disabled", "true");
    await expect.element(browserItem).toBeDisabled();
    await browserItem.click({ force: true });
    expect(onToggleBrowser).not.toHaveBeenCalled();
  });

  it("hides the compact browser item when unavailable", async () => {
    await page.viewport(390, 740);
    await using screen = await render(<Controls browserAvailable={false} />, { router: false });
    await screen.getByRole("button", { name: "Tools", exact: true }).click();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Thread details", exact: true }))
      .toBeVisible();
    expect(
      page.getByRole("menuitemcheckbox", { name: "Browser", exact: true }),
    ).not.toBeInTheDocument();
  });

  it.each([641, 1280])("keeps controls separate and reachable at %ipx", async (width) => {
    await page.viewport(width, 740);
    await using screen = await render(<Controls />, { router: false });
    const names = ["Toggle thread details panel", "Toggle terminal drawer", "Toggle right panel"];
    const rectangles = names.map((name) =>
      screen.getByRole("button", { name, exact: true }).element().getBoundingClientRect(),
    );
    for (const rectangle of rectangles) {
      expect(rectangle.left).toBeGreaterThanOrEqual(0);
      expect(rectangle.right).toBeLessThanOrEqual(width);
      expect(rectangle.width).toBeGreaterThanOrEqual(28);
      expect(rectangle.height).toBeGreaterThanOrEqual(28);
    }
    expect(rectangles[0]!.right).toBeLessThanOrEqual(rectangles[1]!.left);
    expect(rectangles[1]!.right).toBeLessThanOrEqual(rectangles[2]!.left);
  });
});

function Workspace() {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <div data-workspace-area="composer">
        <input aria-label="Message main thread" />
      </div>
      <PanelLayoutControls
        showThreadPanelControl={false}
        showTerminalControl={false}
        terminalAvailable={false}
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={false}
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        rightPanelAvailable
        rightPanelOpen={open}
        rightPanelShortcutLabel={null}
        onToggleTerminal={() => {}}
        onToggleThreadPanel={() => {}}
        onToggleRightPanel={() => setOpen((value) => !value)}
      />
      {open ? (
        <div data-workspace-area="panel">
          <input aria-label="Message side chat" />
        </div>
      ) : null}
    </div>
  );
}

describe("PanelLayoutControls right panel toggle", () => {
  it("focuses the chat composer when a click closes the panel from inside it", async () => {
    await using screen = await render(<Workspace />);
    if (!screen.router) throw new Error("Expected a workspace router");
    using _focus = { [Symbol.dispose]: startWorkspaceFocus(screen.router) };
    await userEvent.click(screen.getByRole("textbox", { name: "Message side chat" }));

    await userEvent.click(screen.getByRole("button", { name: "Toggle right panel" }));

    await expect
      .element(screen.getByRole("textbox", { name: "Message main thread" }))
      .toHaveFocus();
  });

  it("keeps focus on the toggle when a keyboard close follows a press released off it", async () => {
    await using screen = await render(<Workspace />);
    if (!screen.router) throw new Error("Expected a workspace router");
    using _focus = { [Symbol.dispose]: startWorkspaceFocus(screen.router) };
    const toggle = screen.getByRole("button", { name: "Toggle right panel" });
    await userEvent.click(screen.getByRole("textbox", { name: "Message side chat" }));
    await act(() =>
      toggle.element().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    );
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(toggle).toHaveFocus();

    const focusRequests = getWorkspaceFocusRequestVersion();

    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByRole("textbox", { name: "Message side chat" }))
      .not.toBeInTheDocument();
    expect(getWorkspaceFocusRequestVersion()).toBe(focusRequests);
    await expect.element(toggle).toHaveFocus();
  });
});
