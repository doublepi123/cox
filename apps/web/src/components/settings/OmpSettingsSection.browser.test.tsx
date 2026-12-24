import {
  ModelServiceId,
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, type RenderOptions, type Screen } from "../../../test/render";
import { setLanguagePreference, translateCurrent } from "../../i18n";
import { OmpSettingsSection } from "./OmpSettingsSection";
import { OmpRecommendationDialog } from "./OmpRecommendationDialog";
import {
  applyOmpRoleRecommendations,
  emptyOmpSettings,
  ompAutomaticRoleRecommendations,
  ompRecommendationCatalog,
} from "./ompSettings.logic";
import type { OmpRoleModel } from "./OmpRoleRow";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import type { ReactNode } from "react";
import "~/index.css";

const models: readonly OmpRoleModel[] = [
  {
    slug: "cox/main",
    name: "Main model",
    modelId: "gpt-5.5",
    serviceName: "Main service",
    thinkingLevels: ["low", "high", "max"],
  },
  {
    slug: "cox/fast",
    name: "DeepSeek V4.1 Flash",
    modelId: "deepseek/deepseek-v4.1-flash",
    serviceName: "DeepSeek",
    thinkingLevels: ["off", "low"],
  },
  {
    slug: "cox/review",
    name: "Claude Fable 5.2",
    modelId: "claude-fable-5-2",
    serviceName: "Anthropic",
    thinkingLevels: ["medium", "high"],
  },
  {
    slug: "cox/judge",
    name: "JEV 1.16",
    modelId: "jev-1.16.0",
    serviceName: "Typesafe",
    thinkingLevels: ["low"],
  },
];

function renderWithRegistry(ui: ReactNode, options?: RenderOptions) {
  return render(<AppAtomRegistryProvider>{ui}</AppAtomRegistryProvider>, options);
}

const scenarioModels: readonly OmpRoleModel[] = [
  ["terra", "GPT-6.1 Terra", "gpt-6.1-terra"],
  ["sol", "GPT-6.2 Sol", "gpt-6.2-sol"],
  ["kimi", "Kimi K3.1 Pro", "kimi-k3.1-pro"],
  ["custom", "GPT-6 Custom", "gpt-6-custom"],
  ["astra", "GPT-6.3 Astra", "gpt-6.3-astra"],
].map(([id, name, modelId]) => ({
  slug: `cox/${id}`,
  name: name!,
  modelId: modelId!,
  serviceId: "responses",
  serviceName: "Responses",
  kind: "chat",
}));
const scenarioRecommendations = ompAutomaticRoleRecommendations(
  ompRecommendationCatalog(scenarioModels, true),
  { preferredServiceId: "responses" },
);
const scenarioCurrentAutomaticRecommendations = { slow: { selector: "cox/kimi" } } as const;
const scenarioRoleTitles: Readonly<Record<string, string>> = {
  smol: "Fast model",
  slow: "Deep reasoning",
  judge: "Judge",
  image: "Image generation",
  web: "Web research",
};
const scenarioRoleTitle = (role: string) => translateCurrent(scenarioRoleTitles[role] ?? role);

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
  if (
    ["commit", "tiny", "memory", "widget", "judge", "image", "web"].includes(role) &&
    screen.container.querySelector("[data-omp-more-roles]")
  ) {
    await screen.getByRole("button", { name: "Show secondary and specialised roles" }).click();
  }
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
      await screen.getByRole("button", { name: "显示次要和专项角色", exact: true }).click();
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
      const rows = Array.from(screen.container.querySelectorAll<HTMLElement>("[data-omp-role]"));
      expect(rows).toHaveLength(14);
      for (const row of rows) expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      await screen.getByRole("button", { name: "按 OMP 推荐一键配置", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "预览 OMP 推荐模型", exact: true });
      await expect.element(dialog).toBeVisible();
      const popupBox = dialog.element().getBoundingClientRect();
      expect(popupBox.left).toBeGreaterThanOrEqual(0);
      expect(popupBox.right).toBeLessThanOrEqual(390);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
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
    await expect
      .element(roleTrigger(screen, "default"))
      .toHaveTextContent("Main model (Main service)");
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
    await screen
      .getByRole("group", { name: "Main responses", exact: true })
      .getByRole("button", { name: "Reset to let Oh My Pi decide", exact: true })
      .click();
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

  it("shows native subagent roles, automatic picks and the result of resetting an override", async () => {
    setLanguagePreference("en");
    await page.viewport(320, 900);
    const save = vi.fn(async () => true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({
          roleModels: { task: "@slow", slow: "cox/review:high" },
          agentModels: { scout: "cox/main" },
        })}
        models={models}
        ompVersion="19.8.6"
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Subagents");
    expect(roleTrigger(screen, "task")).toHaveTextContent(
      "Follow Delegated tasks → Claude Fable 5.2 (Anthropic)",
    );
    expect(roleTrigger(screen, "reviewer")).toHaveTextContent(
      "Follow Deep reasoning → Claude Fable 5.2 (Anthropic)",
    );
    expect(roleTrigger(screen, "security-reviewer")).toHaveTextContent("Let Oh My Pi decide");
    expect(roleTrigger(screen, "seance")).not.toBeInTheDocument();
    expect(roleTrigger(screen, "scout")).toHaveTextContent("Main model (Main service)");
    await screen.getByRole("button", { name: "Reset to let Oh My Pi decide" }).click();
    for (const agent of ["scout", "sonic"]) {
      await expect
        .element(roleTrigger(screen, agent))
        .toHaveTextContent("Follow Fast model → DeepSeek V4.1 Flash (DeepSeek) (OMP recommended)");
      const button = roleTrigger(screen, agent).element();
      expect(button.scrollHeight).toBeLessThanOrEqual(button.clientHeight);
    }
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenCalledWith(
      makeInstance({ roleModels: { task: "@slow", slow: "cox/review:high" } }),
    );
  });

  it("keeps saved legacy agents and does not guess models for unresolved roles", async () => {
    setLanguagePreference("en");
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({ autoRoleModels: false, agentModels: { seance: "cox/review" } })}
        models={models}
        ompVersion="18.20.3"
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await openGroup(screen, "Subagents");
    expect(roleTrigger(screen, "seance")).toHaveTextContent("Claude Fable 5.2 (Anthropic)");
    expect(roleTrigger(screen, "scout")).toHaveTextContent("Follow Fast model");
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
    expect(roleTrigger(screen, "seance")).toHaveTextContent("Let Oh My Pi decide");
    expect(
      screen.getByRole("option", { name: "Inherit (Oh My Pi default: 2)" }),
    ).toBeInTheDocument();
    await screen.getByRole("textbox", { name: "Maximum concurrent tasks" }).fill("0");
    await screen.getByRole("combobox", { name: "Subagent nesting depth" }).selectOptions("0");
    await screen
      .getByRole("combobox", { name: "Subagent isolation", exact: true })
      .selectOptions("off");
    await expect
      .element(screen.getByRole("combobox", { name: "Cap subagent effort at parent" }))
      .toBeDisabled();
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
    await expect.element(screen.getByRole("combobox", { name: "Thinking titles" })).toBeDisabled();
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

  it("gates thinking titles and parent effort cap by live version", async () => {
    setLanguagePreference("en");
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({ taskCapEffortAtParent: false })}
        models={models}
        ompVersion="19.8.8"
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await openGroup(screen, "Subagents");
    await expect
      .element(screen.getByRole("combobox", { name: "Cap subagent effort at parent" }))
      .toBeEnabled();
    await expect
      .element(screen.getByRole("combobox", { name: "Cap subagent effort at parent" }))
      .toHaveValue("off");
    await openGroup(screen, "Tools & execution");
    await expect.element(screen.getByRole("combobox", { name: "Thinking titles" })).toBeDisabled();
    await expect
      .element(
        screen.getByText(
          "Requires Oh My Pi 19.8.9 or newer. Upgrade Oh My Pi to edit this setting.",
        ),
      )
      .toBeVisible();
  });

  it("persists newer thinking titles and parent effort cap settings and clears them when inherited", async () => {
    setLanguagePreference("en");
    const save = vi.fn(async (_next: ProviderInstanceConfig) => true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance()}
        models={models}
        ompVersion="19.8.9"
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Subagents");
    await screen
      .getByRole("combobox", { name: "Cap subagent effort at parent" })
      .selectOptions("off");
    await openGroup(screen, "Tools & execution");
    await screen.getByRole("combobox", { name: "Thinking titles" }).selectOptions("on");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          taskCapEffortAtParent: false,
          thinkingTitles: true,
        }),
      }),
    );
    await screen
      .getByRole("combobox", { name: "Cap subagent effort at parent" })
      .selectOptions("inherit");
    await screen.getByRole("combobox", { name: "Thinking titles" }).selectOptions("inherit");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    const resetConfig = save.mock.calls.at(-1)?.[0]?.config as Record<string, unknown>;
    expect(resetConfig).not.toHaveProperty("taskCapEffortAtParent");
    expect(resetConfig).not.toHaveProperty("thinkingTitles");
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

  it("previews concrete recommendations and applies them only to the draft", async () => {
    setLanguagePreference("en");
    const save = vi.fn(async (_next: ProviderInstanceConfig) => true);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({ roleModels: { slow: "cox/main" } })}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Role models");
    await screen.getByRole("button", { name: "Show secondary and specialised roles" }).click();
    await expect
      .element(roleTrigger(screen, "smol"))
      .toHaveTextContent("Automatic: DeepSeek V4.1 Flash (DeepSeek) (OMP recommended)");
    await expect
      .element(roleTrigger(screen, "advisor"))
      .toHaveTextContent("Follow Deep reasoning → Main model (Main service)");
    await expect
      .element(roleTrigger(screen, "memory"))
      .toHaveTextContent(
        "Follow Tiny tasks → Fast model → DeepSeek V4.1 Flash (DeepSeek) (OMP recommended)",
      );
    await expect.element(roleTrigger(screen, "image")).toHaveTextContent("Let Oh My Pi decide");
    await screen
      .getByRole("button", { name: "Configure with OMP recommendations", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Preview OMP recommended models" });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(
        dialog.getByText(/Choose models for these roles from OMP's official recommendations/),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByRole("checkbox", { name: "Use recommendation for Fast model" }))
      .toBeChecked();
    await expect
      .element(dialog.getByRole("checkbox", { name: "Use recommendation for Deep reasoning" }))
      .not.toBeChecked();
    await expect
      .element(dialog.getByText("Already customized; this mode keeps the current model."))
      .toBeVisible();
    expect(dialog.getByText("Image generation", { exact: true })).not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Add recommendations to draft" }).click();
    expect(save).not.toHaveBeenCalled();
    await expect
      .element(roleTrigger(screen, "smol"))
      .toHaveTextContent("DeepSeek V4.1 Flash (DeepSeek)");
    await expect.element(roleTrigger(screen, "judge")).toHaveTextContent("JEV 1.16 (Typesafe)");
    await expect
      .element(roleTrigger(screen, "slow"))
      .toHaveTextContent("Main model (Main service)");
    await expect
      .element(roleTrigger(screen, "advisor"))
      .toHaveTextContent("Follow Deep reasoning → Main model (Main service)");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          roleModels: { slow: "cox/main", smol: "cox/fast", judge: "cox/judge" },
        }),
      }),
    );
    const saved = save.mock.calls[0]?.[0] as ProviderInstanceConfig | undefined;
    expect(saved?.config).not.toHaveProperty("roleModels.advisor");
    expect(saved?.config).not.toHaveProperty("roleModels.tiny");
    expect(saved?.config).not.toHaveProperty("roleModels.memory");
    expect(saved?.config).not.toHaveProperty("roleModels.widget");
  });

  it("keeps the final settings content clear of the sticky save bar", async () => {
    setLanguagePreference("en");
    await page.viewport(390, 900);
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance()}
        models={models}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    const tools = screen.getByRole("heading", { name: "Tools & execution", exact: true });
    const saveBar = screen.container.querySelector<HTMLElement>("[data-omp-save-bar]")!;
    window.scrollTo(0, document.documentElement.scrollHeight);
    await expect.element(tools).toBeVisible();
    expect(tools.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      saveBar.getBoundingClientRect().top,
    );
  });

  it("pins an automatic pick and manually enables an unmatched role in the reported catalog", async () => {
    setLanguagePreference("en");
    const draft = emptyOmpSettings();
    const savedDraft = vi.fn();
    const close = vi.fn();
    await using _screen = await renderWithRegistry(
      <OmpRecommendationDialog
        managed
        models={scenarioModels}
        draft={draft}
        recommendations={scenarioRecommendations}
        currentAutomaticRecommendations={scenarioCurrentAutomaticRecommendations}
        roleTitle={scenarioRoleTitle}
        onClose={close}
        onConfirm={(mode, roles, manualSelections) =>
          savedDraft(
            applyOmpRoleRecommendations(draft, scenarioRecommendations, {
              mode,
              roles,
              manualSelections,
            }),
          )
        }
      />,
    );
    const dialog = page.getByRole("dialog", { name: "Preview OMP recommended models" });
    await expect
      .element(dialog.getByRole("checkbox", { name: "Use recommendation for Deep reasoning" }))
      .toBeChecked();
    expect(scenarioRecommendations.slow?.selector).toBe("cox/astra");
    await expect.element(dialog.getByText("Recommended: GPT-6.3 Astra (Responses)")).toBeVisible();
    await expect
      .element(dialog.getByText("Current: automatic · Kimi K3.1 Pro (Responses)"))
      .toBeVisible();
    expect(
      dialog.getByText("Already using the recommended model automatically"),
    ).not.toBeInTheDocument();
    expect(
      dialog.getByText("Already customized; this mode keeps the current model."),
    ).not.toBeInTheDocument();
    await expect
      .element(dialog.getByRole("button", { name: "Add recommendations to draft" }))
      .toBeEnabled();
    await expect.element(dialog.getByRole("status").last()).toHaveTextContent("1 role will change");
    const smol = dialog.getByRole("combobox", { name: "Model for Fast model" });
    await expect.element(smol).toHaveValue("");
    await smol.selectOptions("cox/custom");
    await expect
      .element(dialog.getByRole("checkbox", { name: "Use recommendation for Fast model" }))
      .toBeChecked();
    await expect
      .element(dialog.getByRole("status").last())
      .toHaveTextContent("2 roles will change");
    await dialog.getByRole("button", { name: "Add recommendations to draft" }).click();
    expect(savedDraft).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        roleModels: { slow: "cox/astra", smol: "cox/custom" },
      }),
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it("marks recommended rows as unsaved and clears them cleanly on discard", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance()}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Role models");
    await screen.getByRole("button", { name: "Configure with OMP recommendations" }).click();
    await page.getByRole("button", { name: "Add recommendations to draft" }).click();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Not saved · 3 roles changed");
    expect(screen.container.querySelectorAll("[data-omp-unsaved]")).toHaveLength(2);
    await screen.getByRole("button", { name: "Show secondary and specialised roles" }).click();
    expect(screen.container.querySelectorAll("[data-omp-unsaved]")).toHaveLength(3);
    expect(save).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Discard changes" }).click();
    expect(screen.container.querySelector("[data-omp-unsaved]")).toBeNull();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Service binding and Oh My Pi settings save together.");
    await expect
      .element(roleTrigger(screen, "smol"))
      .toHaveTextContent("Automatic: DeepSeek V4.1 Flash (DeepSeek) (OMP recommended)");
  });

  it("explains when no bound models are available", async () => {
    setLanguagePreference("en");
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance()}
        models={[]}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await openGroup(screen, "Role models");
    await expect
      .element(screen.getByText(/No bound models are available. Bind a model service above/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Configure with OMP recommendations" }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("switch", { name: "Recommend models automatically" }))
      .toBeDisabled();
  });

  it("overwrites a customized role when that preview mode is selected", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({ roleModels: { slow: "cox/main" } })}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Role models");
    await screen
      .getByRole("button", { name: "Configure with OMP recommendations", exact: true })
      .click();
    await page.getByText("Overwrite all with recommendations", { exact: true }).click();
    await page.getByRole("button", { name: "Add recommendations to draft" }).click();
    expect(save).not.toHaveBeenCalled();
    await expect
      .element(roleTrigger(screen, "slow"))
      .toHaveTextContent("Claude Fable 5.2 (Anthropic)");
    await expect
      .element(roleTrigger(screen, "smol"))
      .toHaveTextContent("DeepSeek V4.1 Flash (DeepSeek)");
    await screen.getByRole("button", { name: "Show secondary and specialised roles" }).click();
    await expect.element(roleTrigger(screen, "judge")).toHaveTextContent("JEV 1.16 (Typesafe)");
  });

  it("round-trips the automatic recommendation opt-out and restores unset labels", async () => {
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
    const toggle = screen.getByRole("switch", {
      name: "Recommend models automatically",
    });
    await expect.element(toggle).toBeChecked();
    await toggle.click();
    await expect.element(toggle).not.toBeChecked();
    await expect.element(roleTrigger(screen, "smol")).toHaveTextContent("Let Oh My Pi decide");
    await expect.element(roleTrigger(screen, "advisor")).toHaveTextContent("Let Oh My Pi decide");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: { binaryPath: "custom-omp", autoRoleModels: false },
      }),
    );
    await toggle.click();
    await expect
      .element(roleTrigger(screen, "smol"))
      .toHaveTextContent("Automatic: DeepSeek V4.1 Flash (DeepSeek) (OMP recommended)");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ config: { binaryPath: "custom-omp" } }),
    );
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("keeps explicit native inheritance visible when automatic picks are off", async () => {
    setLanguagePreference("en");
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance({ roleModels: { smol: "cox/fast" } })}
        models={models}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await openGroup(screen, "Role models");
    await screen.getByRole("button", { name: "Show secondary and specialised roles" }).click();
    await screen.getByRole("switch", { name: "Recommend models automatically" }).click();
    await expect
      .element(roleTrigger(screen, "smol"))
      .toHaveTextContent("DeepSeek V4.1 Flash (DeepSeek)");
    await expect
      .element(roleTrigger(screen, "tiny"))
      .toHaveTextContent("Follow Fast model → DeepSeek V4.1 Flash (DeepSeek)");
    await expect
      .element(roleTrigger(screen, "memory"))
      .toHaveTextContent("Follow Tiny tasks → Fast model → DeepSeek V4.1 Flash (DeepSeek)");
    await expect
      .element(roleTrigger(screen, "widget"))
      .toHaveTextContent("Follow Fast model → DeepSeek V4.1 Flash (DeepSeek)");
    await expect.element(roleTrigger(screen, "slow")).toHaveTextContent("Let Oh My Pi decide");
    await expect.element(roleTrigger(screen, "advisor")).toHaveTextContent("Let Oh My Pi decide");
    await expect.element(roleTrigger(screen, "judge")).toHaveTextContent("Let Oh My Pi decide");
  });

  it("leaves missing recommendations to Oh My Pi without promising a main model", async () => {
    setLanguagePreference("en");
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={makeInstance()}
        models={[{ slug: "cox/unrelated", name: "Unrelated model", modelId: "unrelated" }]}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await openGroup(screen, "Role models");
    await expect.element(roleTrigger(screen, "smol")).toHaveTextContent("Let Oh My Pi decide");
    await screen
      .getByRole("button", { name: "Configure with OMP recommendations", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Preview OMP recommended models" });
    await expect
      .element(
        dialog
          .getByText(
            "No current models match the OMP recommendations. Choose a model below manually.",
          )
          .first(),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Add recommendations to draft" }))
      .toBeDisabled();
  });

  it("shows standalone image and web recommendations as information only", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    const instance: ProviderInstanceConfig = {
      driver: ProviderDriverKind.make("omp"),
      config: { model: "anthropic/claude-fable-5-2" },
    };
    const standaloneModels: readonly OmpRoleModel[] = [
      { slug: "anthropic/claude-haiku-5-5", name: "Claude Haiku 5.5" },
      { slug: "openai/gpt-image-2", name: "GPT Image 2" },
      { slug: "web/parallel", name: "Parallel" },
    ];
    await using screen = await renderWithRegistry(
      <OmpSettingsSection
        instance={instance}
        models={standaloneModels}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await openGroup(screen, "Role models");
    await screen.getByRole("button", { name: "Show secondary and specialised roles" }).click();
    await expect
      .element(
        screen.getByText("On independent instances, Oh My Pi picks these recommendations itself."),
      )
      .toBeVisible();
    await expect.element(roleTrigger(screen, "smol")).toHaveTextContent("Let Oh My Pi decide");
    await expect.element(roleTrigger(screen, "image")).toHaveTextContent("Let Oh My Pi decide");
    await expect.element(roleTrigger(screen, "web")).toHaveTextContent("Let Oh My Pi decide");
    expect(
      screen.getByRole("switch", { name: "Recommend models automatically" }),
    ).not.toBeInTheDocument();
    await screen
      .getByRole("button", { name: "Configure with OMP recommendations", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Preview OMP recommended models" });
    await expect
      .element(dialog.getByRole("combobox", { name: "Model for Image generation" }))
      .toHaveValue("openai/gpt-image-2");
    await expect
      .element(dialog.getByRole("checkbox", { name: "Use recommendation for Image generation" }))
      .not.toBeChecked();
    await dialog.getByRole("button", { name: "Add recommendations to draft" }).click();
    expect(save).not.toHaveBeenCalled();
    await expect.element(roleTrigger(screen, "smol")).toHaveTextContent("Claude Haiku 5.5");
    await expect.element(roleTrigger(screen, "image")).toHaveTextContent("Let Oh My Pi decide");
    await screen.getByRole("button", { name: "Apply Oh My Pi settings" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          roleModels: { smol: "anthropic/claude-haiku-5-5" },
        }),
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
