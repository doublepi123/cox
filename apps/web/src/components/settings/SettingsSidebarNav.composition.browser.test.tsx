import "../../index.css";
import { ProjectIconPickerDialog } from "./ProjectIconPickerDialog";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { dismissContextMenu, showContextMenuFallback } from "../../contextMenuFallback";
import { act, render } from "../../../test/render";
import { AppRouteModal } from "../AppRouteModal";
import { SidebarProvider } from "../ui/sidebar";
import { SettingsSidebarNav } from "./SettingsSidebarNav";
import { settingsNavGroups, SETTINGS_SECTION_LABELS } from "./settingsSearch";

it("ignores / and Mod+F while a fallback context menu is open", async () => {
  await page.viewport(1280, 800);
  await using _screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  using _menuCleanup = { [Symbol.dispose]: () => dismissContextMenu() };
  const contextMenu = page.getByRole("menu", { name: "Context menu" });
  const search = page.getByRole("combobox", { name: "Search settings" });

  void showContextMenuFallback([{ id: "unarchive", label: "Unarchive" }]);
  await expect.element(contextMenu).toHaveFocus();

  await userEvent.keyboard("/");
  const modF = new KeyboardEvent("keydown", {
    key: "f",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => contextMenu.element().dispatchEvent(modF));

  expect(modF.defaultPrevented).toBe(false);
  await expect.element(contextMenu).toHaveFocus();
  await expect.element(search).not.toHaveFocus();
});

it("Esc clears a search of spaces and a held Esc keeps Settings open", async () => {
  await page.viewport(1280, 800);
  await using _screen = await render(
    <AppRouteModal label="Settings">
      <SidebarProvider defaultOpen>
        <SettingsSidebarNav pathname="/settings/general" />
      </SidebarProvider>
    </AppRouteModal>,
    { router: "/settings/general" },
  );
  const settings = page.getByRole("dialog", { name: "Settings" });
  const search = page.getByRole("combobox", { name: "Search settings" });
  await expect.element(settings).toHaveFocus();

  for (const text of ["theme", "   "]) {
    await search.fill(text);
    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    await expect.element(search).toHaveFocus();
    await act(() =>
      search.element().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await expect.element(settings).toHaveAttribute("data-open");
  }

  await userEvent.keyboard("{Escape}");
  await expect.element(settings).not.toBeInTheDocument();
});

function renderNav() {
  return render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
}

it("opens search from the physical Slash and F keys on non-US layouts", async () => {
  await using _screen = await renderNav();
  const search = page.getByRole("combobox", { name: "Search settings" });

  for (const { init, opens } of [
    { init: { key: "/", code: "Digit7", shiftKey: true }, opens: true }, // German Shift+7
    { init: { key: ".", code: "Slash" }, opens: true }, // Russian Slash key
    { init: { key: "а", code: "KeyF", ctrlKey: true }, opens: true }, // Russian Ctrl+F
    { init: { key: "?", code: "Slash", shiftKey: true }, opens: false },
  ]) {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    await act(() => document.body.dispatchEvent(event));
    expect(event.defaultPrevented, JSON.stringify(init)).toBe(opens);
    if (opens) await expect.element(search).toHaveFocus();
  }
});

it("ignores / and Mod+F while a fallback context menu is open", async () => {
  await page.viewport(1280, 800);
  await using _screen = await renderNav();
  using _menuCleanup = { [Symbol.dispose]: () => dismissContextMenu() };
  const contextMenu = page.getByRole("menu", { name: "Context menu" });
  const search = page.getByRole("combobox", { name: "Search settings" });

  void showContextMenuFallback([{ id: "unarchive", label: "Unarchive" }]);
  await expect.element(contextMenu).toHaveFocus();

  await userEvent.keyboard("/");
  const modF = new KeyboardEvent("keydown", {
    key: "f",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => contextMenu.element().dispatchEvent(modF));

  expect(modF.defaultPrevented).toBe(false);
  await expect.element(contextMenu).toHaveFocus();
  await expect.element(search).not.toHaveFocus();
});

it("moves Tab through every settings section", async () => {
  await page.viewport(1280, 800);
  await using _screen = await renderNav();
  await userEvent.click(page.getByRole("combobox", { name: "Search settings" }));

  const sections = settingsNavGroups(false)
    .flatMap((group) => group.paths)
    .map((to) => SETTINGS_SECTION_LABELS[to]);
  const tabbed: string[] = [];
  for (let step = 0; step < sections.length; step += 1) {
    await userEvent.tab();
    const section = document.activeElement?.closest("[data-settings-section]");
    if (!section) break;
    tabbed.push(section.textContent ?? "");
  }
  expect(tabbed).toEqual(sections);
});

it.each([1280, 390])("names each group by a heading outside it at %ipx wide", async (width) => {
  await page.viewport(width, 800);
  await using _screen = await renderNav();
  expect(document.querySelector("[data-settings-menu]")).toBeNull();

  for (const name of ["Preferences", "AI & automation", "Projects & code", "System"]) {
    const heading = page.getByRole("heading", { name, level: 3 });
    await expect.element(heading).toBeInTheDocument();
    const group = page.getByRole("group", { name }).element();
    expect(group.getAttribute("aria-labelledby")).toBe(heading.element().id);
    expect(group.contains(heading.element()), `the ${name} heading is inside its group`).toBe(
      false,
    );
  }
  const groups = page.getByRole("group").elements();
  expect(groups).toHaveLength(settingsNavGroups(false).length);
  for (const group of groups) {
    const first = group.querySelector("[data-settings-section]")?.textContent;
    const heading = document.getElementById(group.getAttribute("aria-labelledby") ?? "");
    expect(heading?.tagName, `the group starting at ${first} has no heading`).toBe("H3");
  }
  expect(page.getByRole("tree").query()).toBeNull();
});

it("navigates from a section label in the compact search overlay and closes on blank space", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(640, 800);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  await page.getByRole("button", { name: "Search settings" }).click();
  const compactSearch = page.getByRole("combobox", { name: "Search settings" });
  await expect.element(compactSearch).toHaveFocus();
  await compactSearch.click();
  await expect.element(compactSearch).toHaveFocus();

  await page.getByText("Appearance").click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/appearance"),
  );
  await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();

  await page.getByRole("button", { name: "Search settings" }).click();
  await page.getByRole("heading", { name: "AI & automation" }).click();
  await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();
});

it("renders the phone menu as section cards with compact values and About as the final row", async () => {
  await page.viewport(390, 800);
  await using _screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings" layout="menu" />
    </SidebarProvider>,
    { router: "/settings" },
  );

  const nav = page.getByRole("navigation", { name: "Settings sections" });
  expect(nav.element().hasAttribute("data-settings-menu")).toBe(true);
  expect(document.querySelector("[data-settings-menu-footer]")).toBeNull();

  for (const name of ["Preferences", "AI & automation", "Projects & code", "System"]) {
    const heading = page.getByRole("heading", { name, level: 3 });
    await expect.element(heading).toBeInTheDocument();
    const group = page.getByRole("group", { name }).element();
    expect(group.contains(heading.element()), `the ${name} heading is inside its group`).toBe(
      false,
    );
  }

  const general = page.getByRole("button", { name: "General", exact: true }).element();
  expect(general.querySelector('span[aria-hidden="true"]')?.textContent).toMatch(
    /^(English|简体中文)$/,
  );
  const appearance = page.getByRole("button", { name: "Appearance", exact: true }).element();
  expect(appearance.querySelector('span[aria-hidden="true"]')?.textContent).toMatch(
    /^(System|Light|Dark)$/,
  );

  const about = page.getByRole("button", { name: "About", exact: true }).element();
  expect(about.getAttribute("data-settings-section")).toBe("/settings/about");
  expect(about.querySelector("svg:last-child")?.getAttribute("aria-hidden")).toBe("true");
});

it("keeps a wide result query, clears it on resize, and confines compact Escape to search", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1280, 800);
  await using screen = await renderNav();
  const search = page.getByRole("combobox", { name: "Search settings" });
  const trigger = page.getByRole("button", { name: "Search settings" });
  await search.fill("theme");
  await page.getByRole("option", { name: /^Themes/ }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.hash).toBe("appearance"));
  await expect.element(search).toHaveValue("theme");
  await page.viewport(640, 800);
  await expect.element(trigger).toBeVisible();
  await expect.element(page.getByRole("option", { name: /^Themes/ })).not.toBeInTheDocument();
  await trigger.click();
  await expect.element(search).toHaveValue("");
  let escapes = 0;
  const count = (event: KeyboardEvent) => {
    if (event.key === "Escape") escapes += 1;
  };
  document.addEventListener("keydown", count);
  using _cleanup = { [Symbol.dispose]: () => document.removeEventListener("keydown", count) };
  await search.fill("theme");
  await userEvent.tab();
  await expect.element(page.getByRole("button", { name: "Clear settings search" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(trigger).toHaveFocus();
  expect(escapes).toBe(0);
  await page.viewport(1280, 800);
  await search.click();
  await userEvent.keyboard("{Escape}");
  expect(escapes).toBe(1);
});

it("keeps a non-preset saved icon and a new selection visible after clearing search", async () => {
  const onSelect = vi.fn();
  await using _screen = await render(
    <ProjectIconPickerDialog
      current={{ kind: "lucide", name: "accessibility", color: "gray" }}
      projectName="Cox"
      open
      onOpenChange={() => {}}
      onSelect={onSelect}
    />,
  );
  await expect
    .element(page.getByRole("button", { name: "Accessibility", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  const search = page.getByRole("searchbox", { name: "Search Lucide icons" });
  await search.fill("apple");
  await page.getByRole("button", { name: "Apple", exact: true }).click();
  await search.fill("");
  await expect
    .element(page.getByRole("button", { name: "Apple", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(page.getByRole("button", { name: "Accessibility", exact: true }))
    .toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Save icon" }).click();
  expect(onSelect).toHaveBeenCalledWith({ kind: "lucide", name: "apple", color: "gray" });
});

it("shows a saved custom emoji, rejects invalid input, and clears the field on preset selection", async () => {
  const onSelect = vi.fn();
  await using _screen = await render(
    <ProjectIconPickerDialog
      current={{ kind: "emoji", emoji: "🌵" }}
      projectName="Cox"
      open
      onOpenChange={() => {}}
      onSelect={onSelect}
    />,
  );
  const field = page.getByRole("textbox", { name: "Custom emoji" });
  await expect.element(field).toHaveValue("🌵");
  await field.fill("wrong");
  await expect.element(field).toHaveAttribute("aria-invalid", "true");
  const save = page.getByRole("button", { name: "Save icon" });
  await expect.element(save).toBeDisabled();
  await page.getByRole("button", { name: "Rocket", exact: true }).click();
  await expect.element(field).toHaveValue("");
  await save.click();
  expect(onSelect).toHaveBeenCalledWith({ kind: "emoji", emoji: "🚀" });
});
