import { createRef } from "react";
import "~/index.css";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { Sidebar, SidebarContent, SidebarProvider, SidebarTrigger } from "../ui/sidebar";
import { SidebarChromeFooter, SidebarChromeHeader } from "./SidebarChrome";
import { SidebarHeaderIconButton, SidebarThreadHeader } from "./SidebarThreadHeader";
import { createSearchHighlight } from "./SidebarSearchResults";

vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  useEnvironmentIdentificationMode: () => "none",
}));
vi.mock("../SidebarStageBackdrop", async (original) => ({
  ...(await original<typeof import("../SidebarStageBackdrop")>()),
  useEnvironmentStageLabel: () => null,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
}));
vi.mock("./SidebarThreadUndoNotice", () => ({ SidebarThreadUndoNotice: () => null }));
vi.mock("./SidebarProviderUpdatePill", () => ({ SidebarProviderUpdatePill: () => null }));

function MobileSidebar() {
  return (
    <SidebarProvider>
      <Sidebar aria-label="Main sidebar">
        <SidebarChromeHeader />
        <SidebarContent
          fixedHeader={
            <div className="p-2">
              <SidebarThreadHeader
                hasProjects
                projectScope={<SidebarHeaderIconButton label="Projects">F</SidebarHeaderIconButton>}
                onNewThread={() => {}}
                newThreadDisabled={false}
                newThreadShortcutLabel={null}
                newThreadInProjectShortcutLabel={null}
                showNewThreadInProjectHint={false}
                searchInputRef={createRef<HTMLInputElement>()}
                searchQuery=""
                onSearchQueryChange={() => {}}
                onSearchFocus={() => {}}
                onSearchKeyDown={() => {}}
                isSearching={false}
                searchResultKeys={[]}
                searchHighlight={createSearchHighlight()}
                onClearSearch={() => {}}
              />
            </div>
          }
        >
          <p>看看我当前运行的设备是什么</p>
          {Array.from({ length: 40 }, (_, index) => (
            <p key={index}>Conversation {index + 1}</p>
          ))}
        </SidebarContent>
        <SidebarChromeFooter />
      </Sidebar>
      <SidebarTrigger aria-label="Open navigation" />
    </SidebarProvider>
  );
}

describe("mobile sidebar", () => {
  it.each([320, 390, 430])(
    "fits %ipx screens with distinct touch targets and labeled navigation",
    async (width) => {
      await page.viewport(width, 740);
      await using screen = await render(<MobileSidebar />);
      await screen.getByRole("button", { name: "Open navigation", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Main sidebar", exact: true });
      await expect.element(dialog).toBeVisible();
      const panel = dialog.element();
      await expect
        .poll(
          () =>
            !panel.hasAttribute("data-starting-style") &&
            panel.getAnimations().every((animation) => animation.playState !== "running"),
        )
        .toBe(true);
      const bounds = panel.getBoundingClientRect();
      expect(bounds.width).toBeCloseTo(width, 0);
      expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
      const search = dialog
        .getByRole("combobox", { name: "Search threads", exact: true })
        .element();
      expect(Number.parseFloat(getComputedStyle(search).fontSize)).toBeGreaterThanOrEqual(16);
      await expect.element(dialog.getByRole("link", { name: "Cox home" })).toBeVisible();
      const actions = [
        "Toggle main sidebar",
        "Projects",
        "New thread",
        "Settings",
        "Pull requests",
        "Usage",
      ];
      for (const name of actions) {
        const button = dialog.getByRole("button", { name, exact: true }).element();
        const rect = button.getBoundingClientRect();
        expect(rect.width).toBeGreaterThanOrEqual(44);
        expect(rect.height).toBeGreaterThanOrEqual(44);
        expect(rect.left).toBeGreaterThanOrEqual(bounds.left);
        expect(rect.right).toBeLessThanOrEqual(bounds.right);
      }
      const toolbar = ["Projects", "New thread"].map((name) =>
        dialog.getByRole("button", { name, exact: true }).element().getBoundingClientRect(),
      );
      expect(toolbar[0]!.right).toBeLessThanOrEqual(toolbar[1]!.left);
      const settings = dialog.getByRole("button", { name: "Settings", exact: true });
      expect(settings.element().textContent).toContain("Settings");
      expect(settings.element().getBoundingClientRect().top).toBeGreaterThan(600);
      expect(settings.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(740);
      await settings.click();
      await expect.element(dialog).not.toBeInTheDocument();
    },
  );

  it.each([
    [undefined, 52],
    ["macos", 132],
  ] as const)(
    "places the brand after the sidebar toggle in a wide window: %s",
    async (desktop, left) => {
      const root = document.documentElement;
      if (desktop) root.dataset.coxDesktop = desktop;
      try {
        await page.viewport(1200, 700);
        await using screen = await render(<MobileSidebar />);
        const brand = screen.getByRole("link", { name: "Cox home" }).element();
        expect(brand.getBoundingClientRect().left).toBeCloseTo(left, 0);
      } finally {
        delete root.dataset.coxDesktop;
      }
    },
  );

  it("keeps the brand clear of the macOS traffic lights in a narrow desktop window", async () => {
    const root = document.documentElement;
    root.dataset.coxDesktop = "macos";
    try {
      await page.viewport(600, 700);
      await using screen = await render(<MobileSidebar />);
      await screen.getByRole("button", { name: "Open navigation", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Main sidebar", exact: true });
      await expect.element(dialog).toBeVisible();
      const brand = dialog.getByRole("link", { name: "Cox home" }).element();
      expect(brand.getBoundingClientRect().left).toBeGreaterThanOrEqual(92);
      const toggle = dialog.getByRole("button", { name: "Toggle main sidebar", exact: true });
      expect(toggle.element().getBoundingClientRect().left).toBeGreaterThan(
        brand.getBoundingClientRect().right,
      );
    } finally {
      delete root.dataset.coxDesktop;
    }
  });
});
