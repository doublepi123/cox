import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { EnvironmentPresentation } from "../../state/environments";
import { BackgroundActivitySettingsRow } from "./BackgroundActivitySettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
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

const environmentId = EnvironmentId.make("settings-activity");
const config = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Desk",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "1.0.0",
    orchestrationProtocolVersion: 2,
    capabilities: {},
  },
  auth: {
    policy: "loopback-browser",
    loginMode: "local",
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "cox_session",
  },
  cwd: "/workspace/labs",
  keybindingsConfigPath: "/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/workspace/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: {
    backgroundActivity: {
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: { providerHealthRefreshInterval: 1000 },
    },
  },
});
const environments: EnvironmentPresentation[] = [
  {
    environmentId,
    label: "Desk",
    displayUrl: "http://localhost:12345",
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Desk",
        httpBaseUrl: "http://localhost:12345",
        wsBaseUrl: "ws://localhost:12345/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    serverConfig: config,
  },
];
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments,
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => environmentId,
  usePrimaryEnvironment: () => environments[0]!,
  readEnvironment: () => environments[0]!,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
}));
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

  const sections = settingsNavGroups(false, false)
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

  for (const name of ["Agents", "Code", "Connections"]) {
    const heading = page.getByRole("heading", { name, level: 3 });
    await expect.element(heading).toBeInTheDocument();
    const group = page.getByRole("group", { name }).element();
    expect(group.getAttribute("aria-labelledby")).toBe(heading.element().id);
    expect(group.contains(heading.element()), `the ${name} heading is inside its group`).toBe(
      false,
    );
  }
  const groups = page.getByRole("group").elements();
  expect(groups).toHaveLength(settingsNavGroups(false, false).length);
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
  await expect.element(page.getByRole("combobox", { name: "Search settings" })).toHaveFocus();

  await page.getByText("Appearance").click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/appearance"),
  );
  await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();

  await page.getByRole("button", { name: "Search settings" }).click();
  await page.getByRole("heading", { name: "Agents" }).click();
  await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();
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

it("shows the singular provider interval and one bottom edge around the last toggle row", async () => {
  await page.viewport(1100, 800);
  await using _screen = await render(
    <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
      <BackgroundActivitySettingsRow />
    </SettingsScopeProvider>,
    { router: "/settings/general" },
  );
  await page.getByRole("button", { name: "Configure advanced background activity" }).click();
  const interval = page
    .getByLabelText("Provider health interval in seconds", { exact: true })
    .element();
  const group = interval.closest('[data-slot="number-field"]')!;
  expect(group.parentElement!.nextElementSibling?.textContent).toBe("second");
  const label = page
    .getByText("Pause on client low power", { exact: true })
    .element()
    .closest("label")!;
  expect(getComputedStyle(label).borderBottomWidth).toBe("0px");
  await page.viewport(600, 800);
  await expect.poll(() => getComputedStyle(label).borderBottomWidth).toBe("1px");
});
