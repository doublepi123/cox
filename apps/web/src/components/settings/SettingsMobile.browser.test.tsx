import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useLocation } from "@tanstack/react-router";

import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";
import { LANGUAGE_STORAGE_KEY, setLanguagePreference } from "../../i18n";
import { parseLanguagePreference } from "../../i18n/language";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { SidebarProvider } from "../ui/sidebar";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { SettingsBreadcrumb } from "./SettingsBreadcrumb";
import { SettingsSidebarNav } from "./SettingsSidebarNav";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { GeneralSettingsPanel, AboutSettingsPanel } from "./SettingsPanels";
import { DeviceNotificationsSection } from "./NotificationSettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { SettingsContentLayout, SettingsFrame } from "../../routes/_chat.settings";
import { APP_VERSION } from "../../branding";

function MobileSettingsIndex() {
  return (
    <AppAtomRegistryProvider>
      <SidebarProvider>
        <SettingsScopeProvider search={{}} onChange={() => undefined}>
          <div className="fixed inset-0 flex min-w-0 flex-col">
            <header className="flex h-12 shrink-0 items-center gap-2 border-b ps-4 pe-2">
              <SettingsBreadcrumb pathname="/settings" showSection={false} />
            </header>
            <SettingsSidebarNav pathname="/settings" layout="menu" />
          </div>
        </SettingsScopeProvider>
      </SidebarProvider>
    </AppAtomRegistryProvider>
  );
}

function MobileSettingsSection() {
  const pathname = useLocation({ select: (location) => location.pathname });
  return (
    <AppAtomRegistryProvider>
      <SidebarProvider>
        <SettingsScopeProvider search={{}} onChange={() => undefined}>
          <div className="fixed inset-0 flex min-w-0 flex-col">
            <header className="flex h-12 shrink-0 items-center gap-2 border-b ps-2 pe-2">
              <Button type="button" size="icon-xl" variant="ghost" aria-label="Back">
                Back
              </Button>
              <div className="min-w-0 flex-1 truncate text-sm font-medium">
                {pathname === "/settings/general" ? "常规" : pathname}
              </div>
            </header>
            <GeneralSettingsPanel />
            <DeviceNotificationsSection />
          </div>
        </SettingsScopeProvider>
      </SidebarProvider>
    </AppAtomRegistryProvider>
  );
}

function MobileSettingsContent() {
  const pathname = useLocation({ select: (location) => location.pathname });
  if (pathname !== "/settings" && !pathname.startsWith("/settings/")) return null;
  return (
    <AppAtomRegistryProvider>
      <SidebarProvider>
        <SettingsScopeProvider search={{}} onChange={() => undefined}>
          <SettingsContentLayout />
        </SettingsScopeProvider>
      </SidebarProvider>
    </AppAtomRegistryProvider>
  );
}

async function setupMobileSettings(width: number, height: number, language: "en" | "zh") {
  const originalWidth = window.innerWidth;
  const originalHeight = window.innerHeight;
  const originalLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  await page.viewport(width, height);
  setLanguagePreference(language);
  return {
    async [Symbol.asyncDispose]() {
      setLanguagePreference(parseLanguagePreference(originalLanguage));
      if (originalLanguage === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      await page.viewport(originalWidth, originalHeight);
    },
  };
}

describe("mobile settings", () => {
  it.each(["en", "zh"] as const)(
    "shows About as the last normal row of the mobile menu in %s",
    async (language) => {
      await using _settings = await setupMobileSettings(320, 568, language);
      await using screen = await render(<MobileSettingsIndex />, { router: "/settings" });
      const about = screen.getByRole("button", {
        name: language === "zh" ? "关于" : "About",
        exact: true,
      });
      await expect.element(about).toBeVisible();
      expect(about.element().closest("[data-settings-menu-footer]")).toBeNull();
      expect(about.element().closest('[role="group"]')).not.toBeNull();
      about.element().scrollIntoView({ block: "nearest" });
      await expect
        .poll(() => about.element().getBoundingClientRect().bottom)
        .toBeLessThanOrEqual(568);
      const box = about.element().getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(568);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await expect
        .element(
          screen.getByRole("treeitem", { name: language === "zh" ? "关于" : "About", exact: true }),
        )
        .not.toBeInTheDocument();
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
      await about.click();
      await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/about");
      await screen.rerender(
        <AppAtomRegistryProvider>
          <SidebarProvider>
            <SettingsScopeProvider search={{}} onChange={() => undefined}>
              <AboutSettingsPanel />
            </SettingsScopeProvider>
          </SidebarProvider>
        </AppAtomRegistryProvider>,
      );
      await expect
        .element(
          screen.getByRole("button", {
            name: language === "zh" ? `复制版本号 ${APP_VERSION}` : `Copy version ${APP_VERSION}`,
            exact: true,
          }),
        )
        .toBeVisible();
      const licenses = screen.getByRole("link", {
        name: language === "zh" ? "查看许可证" : "View licenses",
        exact: true,
      });
      await expect.element(licenses).toBeVisible();
      expect(licenses.element().getAttribute("href")).toContain("/settings/open-source-licenses");
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
      for (const scroll of screen.container.querySelectorAll<HTMLElement>(
        "[data-settings-page-scroll]",
      )) {
        expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth);
      }
    },
  );

  it("shows sections as a first-level menu and opens a section from it", async () => {
    await using _settings = await setupMobileSettings(320, 740, "zh");
    await using screen = await render(<MobileSettingsIndex />, { router: "/settings" });
    const breadcrumb = screen.getByRole("navigation", { name: "设置面包屑" });
    await expect.element(breadcrumb).toHaveTextContent("设置");
    const sections = screen.getByRole("navigation", { name: "设置分类" });
    await expect.element(sections).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "常规", exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "模型服务", exact: true }))
      .toBeVisible();
    await expect.element(screen.getByRole("combobox", { name: "搜索设置" })).toBeVisible();
    expect(screen.container.querySelector('[role="combobox"][aria-label="设置分类"]')).toBeNull();
    await screen.getByRole("button", { name: "外观", exact: true }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/appearance");
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
  });

  it("keeps section pages free of the section picker", async () => {
    await using _settings = await setupMobileSettings(320, 740, "zh");
    await using screen = await render(<MobileSettingsSection />, { router: "/settings/general" });
    await expect.element(screen.getByRole("button", { name: "Back" })).toBeVisible();
    expect(screen.container.querySelector('[role="tree"]')).toBeNull();
    expect(screen.container.querySelector('[role="combobox"][aria-label="设置分类"]')).toBeNull();
  });

  it("searches from the first-level menu and navigates to a result", async () => {
    await using _settings = await setupMobileSettings(375, 812, "en");
    await using screen = await render(<MobileSettingsIndex />, { router: "/settings" });
    const searchInput = screen.getByRole("combobox", { name: "Search settings" }).element();
    expect(searchInput.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(Number.parseFloat(getComputedStyle(searchInput).fontSize)).toBeGreaterThanOrEqual(16);
    await screen.getByRole("combobox", { name: "Search settings" }).fill("Interface font");
    await expect
      .element(screen.getByRole("option", { name: "Interface font Appearance" }))
      .toBeVisible();
    await screen.getByRole("option", { name: "Interface font Appearance" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/appearance");
    await expect.poll(() => screen.router?.state.location.hash).toBe("interface-font");
  });

  it("restores the menu query, active result, and focus after Back from a result", async () => {
    await using _settings = await setupMobileSettings(375, 520, "en");
    await using screen = await render(<MobileSettingsContent />, { router: "/settings" });
    const search = page.getByRole("combobox", { name: "Search settings" });
    await search.fill("font");
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{ArrowDown}");
    const options = page.getByRole("option").elements();
    const selected = options.find((option) => option.getAttribute("aria-selected") === "true");
    expect(selected).toBeDefined();
    const selectedId = selected!.id;
    expect(selectedId).not.toBe(options[0]?.id);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/appearance");
    await page.getByRole("button", { name: "Back" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings");
    const restoredSearch = page.getByRole("combobox", { name: "Search settings" });
    await expect.element(restoredSearch).toHaveValue("font");
    await expect.element(restoredSearch).toHaveFocus();
    await expect
      .poll(() => document.getElementById(selectedId)?.getAttribute("aria-selected"))
      .toBe("true");
    await act(() => screen.router!.navigate({ to: "/" }));
    await act(() => screen.router!.navigate({ to: "/settings" }));
    await expect.element(page.getByRole("combobox", { name: "Search settings" })).toHaveValue("");
  });

  it("restores the menu scroll position and focus after Back from a scrolled menu", async () => {
    await using _settings = await setupMobileSettings(320, 568, "en");
    await using screen = await render(<MobileSettingsContent />, { router: "/settings" });
    const about = page.getByRole("button", { name: "About", exact: true });
    about.element().scrollIntoView({ block: "end" });
    await expect
      .poll(() => about.element().getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(568);
    const viewport = document.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    const previousScrollTop = viewport.scrollTop;
    expect(previousScrollTop).toBeGreaterThan(0);
    await act(() => (about.element() as HTMLButtonElement).click());
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/about");
    await page.getByRole("button", { name: "Back" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings");
    const restoredViewport = document.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )!;
    await expect
      .poll(() => Math.abs(restoredViewport.scrollTop - previousScrollTop))
      .toBeLessThan(1);
    await expect.element(page.getByRole("button", { name: "About", exact: true })).toHaveFocus();
  });

  it("restores search state without focusing the search field after a touch Back", async () => {
    await using _settings = await setupMobileSettings(375, 600, "en");
    await using screen = await render(<MobileSettingsContent />, { router: "/settings" });
    const search = page.getByRole("combobox", { name: "Search settings" });
    await search.fill("Interface font");
    const result = page.getByRole("option", { name: "Interface font Appearance" });
    await act(() => {
      result
        .element()
        .dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", button: 0 }),
        );
      (result.element() as HTMLButtonElement).click();
    });
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/appearance");
    await page.getByRole("button", { name: "Back" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings");
    const restoredSearch = page.getByRole("combobox", { name: "Search settings" });
    await expect.element(restoredSearch).toHaveValue("Interface font");
    await expect.element(restoredSearch).not.toHaveFocus();
  });

  it("fits narrow screens, keeps switches beside their labels, and preserves desktop columns", async () => {
    await using _settings = await setupMobileSettings(320, 812, "en");
    await using screen = await render(<MobileSettingsSection />, { router: "/settings/general" });
    for (const width of [320, 375, 390, 430, 768, 1280]) {
      await page.viewport(width, 812);
      const scroll = screen.container.querySelector<HTMLElement>("[data-settings-page-scroll]")!;
      expect(scroll.scrollWidth, `settings overflow at ${width}px`).toBeLessThanOrEqual(
        scroll.clientWidth,
      );
      const language = screen.getByRole("combobox", { name: "Interface language" }).element();
      const languageTitle = screen.getByRole("heading", { name: "Interface language" }).element();
      const nestedSelects = (["Thread notifications", "Project order"] as const).map((name) => {
        const select = screen.getByRole("combobox", { name }).element();
        const control = select.closest<HTMLElement>('[data-slot="settings-control"]')!;
        return { name, select, control };
      });
      const toggle = screen.getByRole("switch", { name: "In-app notifications" }).element();
      const toggleTitle = screen.getByRole("heading", { name: "In-app notifications" }).element();
      if (width < 640) {
        expect(
          Math.abs(toggle.getBoundingClientRect().top - toggleTitle.getBoundingClientRect().top),
        ).toBeLessThan(5);
        expect(language.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
        expect(language.getBoundingClientRect().top).toBeGreaterThan(
          languageTitle.getBoundingClientRect().bottom,
        );
        for (const { name, select, control } of nestedSelects) {
          expect(
            select.getBoundingClientRect().height,
            `${name} height at ${width}px`,
          ).toBeGreaterThanOrEqual(44);
          expect(
            Math.abs(select.getBoundingClientRect().width - control.getBoundingClientRect().width),
            `${name} width at ${width}px`,
          ).toBeLessThan(1.5);
        }
      } else {
        expect(toggle.getBoundingClientRect().left).toBeGreaterThan(
          toggleTitle.getBoundingClientRect().right,
        );
        expect(language.getBoundingClientRect().left).toBeGreaterThan(
          languageTitle.getBoundingClientRect().right,
        );
        for (const { name, select } of nestedSelects) {
          expect(
            select.getBoundingClientRect().height,
            `${name} height at ${width}px`,
          ).toBeLessThan(44);
        }
      }
    }
  });

  it("fills wrapped nested selects in a narrow settings row at desktop widths", async () => {
    await using _settings = await setupMobileSettings(680, 900, "en");
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <SettingsScopeProvider search={{}} onChange={() => undefined}>
            <div className="flex w-[680px] max-w-full">
              <nav className="w-60 shrink-0">Settings</nav>
              <div className="min-w-0 flex-1">
                <GeneralSettingsPanel />
                <DeviceNotificationsSection />
              </div>
            </div>
          </SettingsScopeProvider>
        </SidebarProvider>
      </AppAtomRegistryProvider>,
    );
    for (const name of ["Thread notifications", "Project order"] as const) {
      const select = screen.getByRole("combobox", { name }).element();
      const title = screen.getByRole("heading", { name }).element();
      const control = select.closest<HTMLElement>('[data-slot="settings-control"]')!;
      const selectBox = select.getBoundingClientRect();
      expect(selectBox.top, name).toBeGreaterThan(title.getBoundingClientRect().bottom);
      expect(selectBox.height, name).toBeGreaterThanOrEqual(44);
      expect(
        Math.abs(selectBox.width - control.getBoundingClientRect().width),
        `${name} width`,
      ).toBeLessThan(1.5);
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(680);
  });

  it("expands text fields and section actions on narrow screens only", async () => {
    await using _settings = await setupMobileSettings(320, 740, "en");
    await using screen = await render(
      <SettingsSection
        title="Runtime"
        headerAction={
          <Tooltip>
            <TooltipTrigger render={<Button size="xs">Update</Button>} />
          </Tooltip>
        }
      >
        <SettingsRow title="API URL" control={<Input size="sm" aria-label="API URL" />} />
      </SettingsSection>,
    );
    const input = screen.getByRole("textbox", { name: "API URL" });
    const update = screen.getByRole("button", { name: "Update" });
    expect(input.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(update.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    await page.viewport(1280, 800);
    expect(input.element().getBoundingClientRect().height).toBeLessThan(44);
    expect(update.element().getBoundingClientRect().height).toBeLessThan(44);
  });
});

describe("desktop settings window", () => {
  it("fills the available width instead of shrinking beside the window backdrop", async () => {
    await using _settings = await setupMobileSettings(1440, 900, "zh");
    using _bridge = stubGlobal("coxDesktop", { windowKind: "settings" });
    await using screen = await render(
      <SidebarProvider>
        <SettingsFrame>
          <div className="flex min-h-0 flex-1">
            <nav className="w-60 shrink-0">设置</nav>
            <section data-settings-content className="min-w-0 flex-1">
              常规
            </section>
          </div>
        </SettingsFrame>
      </SidebarProvider>,
    );
    const frame = screen.container.querySelector("main")!.getBoundingClientRect();
    const content = screen.container
      .querySelector("[data-settings-content]")!
      .getBoundingClientRect();
    expect(frame.width).toBe(1440);
    expect(content.right).toBe(1440);
  });
});
