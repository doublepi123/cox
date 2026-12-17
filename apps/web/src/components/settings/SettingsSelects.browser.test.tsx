import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import type { ReactNode } from "react";

import "~/index.css";
import { render } from "../../../test/render";
import { LANGUAGE_STORAGE_KEY, setLanguagePreference } from "../../i18n";
import { parseLanguagePreference } from "../../i18n/language";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { SidebarProvider } from "../ui/sidebar";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import {
  DiffsSettingsPanel,
  GeneralSettingsPanel,
  MaintenanceSettingsPanel,
} from "./SettingsPanels";

function Frame({ children }: { readonly children: ReactNode }) {
  return (
    <AppAtomRegistryProvider>
      <SidebarProvider>
        <SettingsScopeProvider search={{}} onChange={() => undefined}>
          {children}
        </SettingsScopeProvider>
      </SidebarProvider>
    </AppAtomRegistryProvider>
  );
}

async function inLanguage(language: "en" | "zh") {
  const originalLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 900);
  setLanguagePreference(language);
  return {
    async [Symbol.asyncDispose]() {
      setLanguagePreference(parseLanguagePreference(originalLanguage));
      if (originalLanguage === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      await page.viewport(previous.width, previous.height);
    },
  };
}

function expectWholeValue(name: string) {
  const trigger = page.getByRole("combobox", { name, exact: true });
  const value = trigger.element().querySelector<HTMLElement>('[data-slot="select-value"]')!;
  expect(value.scrollWidth, name).toBeLessThanOrEqual(value.clientWidth);
}

const PANELS = {
  general: GeneralSettingsPanel,
  diffs: DiffsSettingsPanel,
  maintenance: MaintenanceSettingsPanel,
} as const;

it.each([
  ["en", "general", "Project order"],
  ["zh", "general", "项目顺序"],
  ["en", "diffs", "Diff colors"],
  ["zh", "diffs", "差异颜色"],
  ["en", "maintenance", "Background activity profile"],
  ["zh", "maintenance", "后台活动配置"],
] as const)("shows the whole %s value of the %s select %s", async (language, panel, name) => {
  await using _language = await inLanguage(language);
  const Panel = PANELS[panel];
  await using _screen = await render(
    <Frame>
      <Panel />
    </Frame>,
  );
  await expect.element(page.getByRole("combobox", { name, exact: true })).toBeVisible();
  expectWholeValue(name);
});
