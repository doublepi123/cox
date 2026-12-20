import {
  ModelServiceId,
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, type RenderOptions, type Screen } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { OmpSettingsSection } from "./OmpSettingsSection";
import type { OmpRoleModel } from "./OmpRoleRow";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import type { ReactNode } from "react";
import "~/index.css";

const models: readonly OmpRoleModel[] = [
  { slug: "cox/main", name: "Main model", thinkingLevels: ["low", "high", "max"] },
  { slug: "cox/fast", name: "Fast model", thinkingLevels: ["off", "low"] },
  { slug: "cox/review", name: "Review model", thinkingLevels: ["medium", "high"] },
];

function renderWithRegistry(ui: ReactNode, options?: RenderOptions) {
  return render(<AppAtomRegistryProvider>{ui}</AppAtomRegistryProvider>, options);
}

function makeInstance(config: Record<string, unknown> = {}): ProviderInstanceConfig {
  return {
    driver: ProviderDriverKind.make("omp"),
    modelService: { serviceId: ModelServiceId.make("shared"), modelIds: ["main", "fast"] },
    config: { binaryPath: "custom-omp", ...config },
  };
}

function roleTrigger(screen: Screen, role: string) {
  return screen.getByRole("button", { name: new RegExp(`^Model for ${role}: `) });
}

async function openGroup(screen: Screen, name: string) {
  await screen.getByRole("button", { name: `Toggle ${name}`, exact: true }).click();
}

async function openRole(screen: Screen, role: string) {
  await roleTrigger(screen, role).click();
  await expect
    .element(page.getByRole("combobox", { name: `Model mode for ${role}`, exact: true }))
    .toBeVisible();
}

async function closeRole() {
  await userEvent.keyboard("{Escape}");
}

describe("Oh My Pi native settings", () => {
  it("lays out collapsed and expanded groups in light and dark themes", async () => {
    setLanguagePreference("en");
    await page.viewport(1100, 1000);
    const container = document.createElement("div");
    container.style.width = "min(920px, calc(100vw - 32px))";
    container.style.margin = "0 auto";
    const previousPadding = document.body.style.padding;
    const previousBackground = document.body.style.background;
    const previousMinHeight = document.body.style.minHeight;
    document.body.style.padding = "16px";
    document.body.style.minHeight = "100vh";
    document.body.style.background = "var(--background)";
    document.documentElement.classList.remove("dark");
    try {
      await using screen = await renderWithRegistry(
        <OmpSettingsSection
          instance={makeInstance()}
          models={models}
          readOnly={false}
          onUpdate={vi.fn()}
        />,
        { container },
      );
      expect(screen.container.querySelectorAll('button[aria-label^="Toggle "]')).toHaveLength(6);
      expect(roleTrigger(screen, "default")).not.toBeInTheDocument();
      await page.viewport(1100, 2200);
      await openGroup(screen, "Role models");
      expect(roleTrigger(screen, "default")).toBeVisible();
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1100);
      document.documentElement.classList.add("dark");
    } finally {
      document.documentElement.classList.remove("dark");
      document.body.style.padding = previousPadding;
      document.body.style.background = previousBackground;
      document.body.style.minHeight = previousMinHeight;
    }
  });

  it("shows the Chinese summaries and keeps a narrow viewport free of horizontal overflow", async () => {
    setLanguagePreference("zh");
    await page.viewport(390, 900);
    const container = document.createElement("div");
    container.style.width = "calc(100vw - 24px)";
    container.style.margin = "0 auto";
    document.body.style.padding = "12px";
    try {
      await using screen = await renderWithRegistry(
        <OmpSettingsSection
          instance={makeInstance({ roleModels: { default: "cox/main:high" } })}
          models={models}
          readOnly={false}
          onUpdate={vi.fn()}
        />,
        { container },
      );
      await expect.element(screen.getByText("1 项自定义").first()).toBeVisible();
      await screen.getByRole("button", { name: "展开或收起角色模型", exact: true }).click();
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
      const rows = Array.from(screen.container.querySelectorAll<HTMLElement>("[data-omp-role]"));
      expect(rows).toHaveLength(14);
      for (const row of rows) expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    } finally {
      document.body.style.padding = "";
    }
  });

  it("saves model, thinking and ordered fallbacks, preserving an explicitly empty fallback list", async () => {
    setLanguagePreference("en");
    const save = vi.fn(async () => true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance()}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Role models");
    await openRole(screen, "default");
    await page.getByRole("combobox", { name: "Model mode for default" }).selectOptions("model");
    await page.getByRole("combobox", { name: "default thinking strength" }).selectOptions("high");
    await page
      .getByRole("combobox", { name: "Fallback behavior for default" })
      .selectOptions("custom");
    await page.getByRole("combobox", { name: "Add fallback model" }).fill("cox/review");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("button", { name: "Move fallback 2 up for default" }).click();
    await closeRole();
    await expect.element(roleTrigger(screen, "default")).toHaveTextContent("Main model");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          roleModels: { default: "cox/main:high" },
          roleFallbacks: { default: ["cox/review", "cox/fast"] },
        }),
      }),
    );
    await openRole(screen, "default");
    await page
      .getByRole("combobox", { name: "Fallback behavior for default" })
      .selectOptions("none");
    await closeRole();
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ roleFallbacks: { default: [] } }),
      }),
    );
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("preserves model ids whose colon suffix is not a thinking level", async () => {
    setLanguagePreference("en");
    const save = vi.fn(async () => true);
    const instance: ProviderInstanceConfig = {
      driver: ProviderDriverKind.make("omp"),
      config: { binaryPath: "custom-omp", roleModels: { default: "ollama/qwen:7b" } },
    };
    await using screen = await renderWithRegistry(
      <OmpSettingsSection instance={instance} models={[]} readOnly={false} onUpdate={save} />,
    );
    await openGroup(screen, "Role models");
    await openRole(screen, "default");
    await expect
      .element(page.getByRole("textbox", { name: "Custom selector for default", exact: true }))
      .toHaveValue("ollama/qwen:7b");
    await expect
      .element(page.getByRole("combobox", { name: "default thinking strength", exact: true }))
      .toHaveValue("");
    await closeRole();
    await openGroup(screen, "Advisor & planning");
    await screen.getByRole("combobox", { name: "Advisor", exact: true }).selectOptions("on");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          roleModels: { default: "ollama/qwen:7b" },
          advisorEnabled: true,
        }),
      }),
    );
  });

  it("blocks role cycles and warns about unavailable custom models without discarding the draft", async () => {
    setLanguagePreference("en");
    const save = vi.fn(async () => true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({
          roleModels: { default: "@plan", plan: "@default", tiny: "cox/missing:max" },
        })}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expect
      .element(
        screen.getByText("Role references form a cycle. Choose a different role or model.").first(),
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("Model not in the current list: cox/missing"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Apply Oh My Pi settings" }))
      .toBeDisabled();
    await screen.getByRole("button", { name: "Reset default", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Apply Oh My Pi settings" }))
      .toBeEnabled();
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          roleModels: { plan: "@default", tiny: "cox/missing:max" },
        }),
      }),
    );
  });

  it("persists false and zero native options and disables settings gated by the live version", async () => {
    setLanguagePreference("en");
    const save = vi.fn(async () => true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance()}
        models={models}
        ompVersion="18.20.2"
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Subagents");
    expect(
      screen.getByRole("option", { name: "Inherit (Oh My Pi default: 2)" }),
    ).toBeInTheDocument();
    await screen.getByRole("textbox", { name: "Maximum concurrent tasks" }).fill("0");
    await screen.getByRole("combobox", { name: "Subagent nesting depth" }).selectOptions("0");
    await screen
      .getByRole("combobox", { name: "Subagent isolation", exact: true })
      .selectOptions("off");
    await openGroup(screen, "Advisor & planning");
    await screen.getByRole("combobox", { name: "Advisor", exact: true }).selectOptions("on");
    await expect
      .element(
        screen.getByText("Advisor calls use additional model requests and may increase charges."),
      )
      .toBeVisible();
    await screen
      .getByRole("combobox", { name: "Planning prewalk", exact: true })
      .selectOptions("on");
    await openGroup(screen, "Context & memory");
    await screen.getByRole("combobox", { name: "Automatic compaction" }).selectOptions("off");
    await screen.getByRole("textbox", { name: "Compaction threshold (%)" }).fill("0");
    await screen.getByRole("textbox", { name: "Recent tokens to keep" }).fill("0");
    await openGroup(screen, "Tools & execution");
    await screen
      .getByRole("combobox", { name: "Edit mode", exact: true })
      .selectOptions("hashline");
    await screen.getByRole("combobox", { name: "Language server (LSP)" }).selectOptions("off");
    await screen.getByRole("combobox", { name: "Python evaluation" }).selectOptions("on");
    await screen.getByRole("combobox", { name: "JavaScript evaluation" }).selectOptions("off");
    await expect
      .element(screen.getByRole("textbox", { name: "MCP namespace threshold" }))
      .toBeDisabled();
    expect(screen.getByRole("option", { name: /^magic/ })).toBeDisabled();
    await openGroup(screen, "Fallbacks & presets");
    await expect.element(screen.getByRole("combobox", { name: "Default preset" })).toBeDisabled();
    await expect.element(screen.getByRole("textbox", { name: "New preset name" })).toBeEnabled();
    await screen.getByRole("textbox", { name: "New preset name" }).fill("Available on 18");
    await expect.element(screen.getByRole("button", { name: "Create preset" })).toBeEnabled();
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          taskMaxConcurrency: 0,
          taskMaxRecursionDepth: 0,
          taskIsolation: false,
          advisorEnabled: true,
          prewalkEnabled: true,
          compactionEnabled: false,
          compactionThresholdPercent: 0,
          compactionKeepRecentTokens: 0,
          editMode: "hashline",
          lspEnabled: false,
          evalPython: true,
          evalJavaScript: false,
        }),
      }),
    );
  });

  it("creates, duplicates, renames and selects model presets", async () => {
    setLanguagePreference("en");
    const save = vi.fn(async () => true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({ roleModels: { default: "cox/main:high" } })}
        models={models}
        ompVersion="19.8.6"
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Fallbacks & presets");
    await screen.getByRole("textbox", { name: "New preset name" }).fill("Review");
    await screen.getByRole("button", { name: "Create preset" }).click();
    await screen.getByRole("combobox", { name: "Default preset" }).selectOptions("Review");
    await screen.getByRole("button", { name: "Duplicate" }).first().click();
    const copy = screen.getByRole("region", { name: "Review-copy", exact: true });
    await copy.getByRole("textbox", { name: "Preset name for Review-copy" }).fill("Review safe");
    await copy.getByRole("button", { name: "Rename" }).click();
    await screen.getByRole("combobox", { name: "Default preset" }).selectOptions("Review safe");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          modelPreset: "Review safe",
          modelPresets: {
            Review: { modelRoles: { default: "cox/main:high" } },
            "Review safe": { modelRoles: { default: "cox/main:high" } },
          },
        }),
      }),
    );
  });

  it("keeps preset management available on OMP 18 while gating only the default picker", async () => {
    setLanguagePreference("en");
    const save = vi.fn(async () => true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({ roleModels: { default: "cox/main:high" } })}
        models={models}
        ompVersion="18.20.2"
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Fallbacks & presets");
    await expect.element(screen.getByRole("combobox", { name: "Default preset" })).toBeDisabled();
    await screen.getByRole("textbox", { name: "New preset name" }).fill("Legacy");
    await screen.getByRole("button", { name: "Create preset" }).click();
    const legacy = screen.getByRole("region", { name: "Legacy", exact: true });
    await legacy
      .getByRole("combobox", { name: "Default thinking strength for Legacy" })
      .selectOptions("high");
    await legacy.getByRole("button", { name: "Update from current role models" }).click();
    await legacy.getByRole("button", { name: "Duplicate" }).click();
    const copy = screen.getByRole("region", { name: "Legacy-copy", exact: true });
    await copy.getByRole("textbox", { name: "Preset name for Legacy-copy" }).fill("Legacy safe");
    await copy.getByRole("button", { name: "Rename" }).click();
    const renamed = screen.getByRole("region", { name: "Legacy safe", exact: true });
    await expect
      .element(renamed.getByRole("combobox", { name: "Default thinking strength for Legacy safe" }))
      .toHaveValue("high");
    await legacy.getByRole("button", { name: "Delete" }).click();
    await expect
      .element(screen.getByRole("region", { name: "Legacy", exact: true }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        config: {
          binaryPath: "custom-omp",
          roleModels: { default: "cox/main:high" },
          modelPresets: {
            "Legacy safe": {
              modelRoles: { default: "cox/main:high" },
              defaultThinkingLevel: "high",
            },
          },
        },
      }),
    );
  });

  it("preserves a dirty draft through a conflict and a failed save", async () => {
    setLanguagePreference("en");
    const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance()}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Role models");
    await openRole(screen, "default");
    await page.getByRole("combobox", { name: "Model mode for default" }).selectOptions("model");
    await closeRole();
    await screen.rerender(
      <AppAtomRegistryProvider>
        <OmpSettingsSection
          instance={makeInstance({ roleModels: { plan: "cox/fast" } })}
          models={models}
          readOnly={false}
          onUpdate={save}
        />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(
        screen.getByText(
          "Saved Oh My Pi configuration changed elsewhere. Discard to load it, or keep this draft and apply it explicitly.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Apply Oh My Pi settings" }))
      .toBeDisabled();
    await screen.getByRole("button", { name: "Keep my draft for review" }).click();
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    await expect
      .element(screen.getByText("Configuration was not saved. Your draft is preserved."))
      .toBeVisible();
    await screen.getByRole("button", { name: "Retry saving" }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Configuration saved");
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          roleModels: { default: "cox/main" },
        }),
      }),
    );
  });
});
