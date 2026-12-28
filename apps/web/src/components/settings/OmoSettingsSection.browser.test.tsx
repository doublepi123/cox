import {
  EnvironmentId,
  ModelServiceConfig,
  ModelServiceId,
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, act, type Screen } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { OmoSettingsSection } from "./OmoSettingsSection";
import { ModelServiceBindingSection } from "./ModelServiceBindingSection";
import "~/index.css";

const state = vi.hoisted(() => ({ services: {} }));
vi.mock(import("../../environments/primary/httpLayer"), async () => {
  const { layerRemoteHttpClient } = await import("@t3tools/client-runtime/rpc");
  const Layer = await import("effect/Layer");
  const { FetchHttpClient } = await import("effect/http");
  return {
    layer: Layer.merge(
      layerRemoteHttpClient(async () => new Response(null, { status: 503 })),
      Layer.succeed(FetchHttpClient.RequestInit, { credentials: "same-origin" }),
    ),
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
const decodeService = Schema.decodeSync(ModelServiceConfig);
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_id: unknown, selector: (settings: unknown) => unknown) =>
    selector({ modelServices: state.services })) as never,
}));

const instanceConfig = {
  binaryPath: "custom-omo",
  agentModels: { explore: "cox/Vendor/Exact" },
  categoryModels: {},
  agentReasoning: {},
  categoryReasoning: {},
};
const instance: ProviderInstanceConfig = {
  driver: ProviderDriverKind.make("omo"),
  modelService: { serviceId: ModelServiceId.make("shared"), modelIds: ["Vendor/Exact", "other"] },
  config: instanceConfig,
};
const models = [
  {
    slug: "cox/Vendor/Exact",
    name: "Vendor/Exact",
    reasoningLevels: ["low", "high", "max"] as const,
  },
  { slug: "cox/other", name: "Other model", reasoningLevels: ["off", "low"] as const },
];
const officialModels = [
  {
    slug: "cox/astra",
    name: "GPT-6.3 Astra",
    modelId: "gpt-6.3-astra",
    reasoningLevels: ["low", "medium", "high", "xhigh"] as const,
  },
  {
    slug: "cox/haiku",
    name: "Claude Haiku 5.5",
    modelId: "claude-haiku-5-5",
    reasoningLevels: ["off", "low", "medium", "high"] as const,
  },
];

async function sizedViewport(width: number) {
  const originalWidth = window.innerWidth;
  const originalHeight = window.innerHeight;
  await page.viewport(width, 900);
  return {
    async [Symbol.asyncDispose]() {
      await page.viewport(originalWidth, originalHeight);
    },
  };
}

function escapeRole(role: string) {
  return role.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function roleTrigger(screen: Screen, role: string) {
  return screen.getByRole("button", { name: new RegExp(`^Model for ${escapeRole(role)}: `) });
}

async function expand(screen: Screen) {
  await screen.getByRole("button", { name: "Customize specialized tasks" }).click();
}

async function openRole(screen: Screen, role: string) {
  await roleTrigger(screen, role).click();
  await expect.element(page.getByRole("combobox", { name: role, exact: true })).toBeVisible();
}

async function closeRole() {
  await userEvent.keyboard("{Escape}");
}

describe("OMO native roles", () => {
  it("starts collapsed with an automatic summary and lists categories before agents", async () => {
    setLanguagePreference("en");
    await using screen = await render(
      <OmoSettingsSection
        instance={{ ...instance, config: { ...instanceConfig, agentModels: {} } }}
        models={models}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await expect
      .element(screen.getByText("All roles choose their model automatically."))
      .toBeVisible();
    await expect.element(roleTrigger(screen, "explore")).not.toBeInTheDocument();
    await expand(screen);
    await expect
      .element(screen.getByRole("button", { name: "Hide specialized tasks" }))
      .toHaveAttribute("aria-expanded", "true");
    const categories = screen.getByRole("region", { name: "Categories" }).element();
    const agents = screen.getByRole("region", { name: "Agents" }).element();
    expect(categories.compareDocumentPosition(agents) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(categories.querySelectorAll('[role="group"]')).toHaveLength(9);
    expect(agents.querySelectorAll('[role="group"]')).toHaveLength(4);
    await screen.getByRole("button", { name: "Hide specialized tasks" }).click();
    await expect.element(roleTrigger(screen, "explore")).not.toBeInTheDocument();
  });

  it("shows the current role catalog on 5.1.180 and keeps retired roles on 5.1.164", async () => {
    setLanguagePreference("en");
    const configured = {
      ...instance,
      config: {
        ...instanceConfig,
        agentModels: { explore: "cox/other", librarian: "cox/Vendor/Exact" },
        categoryModels: {
          ultrabrain: "cox/other",
          artistry: "cox/Vendor/Exact",
          writing: "cox/other",
          git: "cox/other",
        },
        categoryReasoning: { ultrabrain: "low" },
      },
    };
    const currentSave = vi.fn();
    await using current = await render(
      <OmoSettingsSection
        instance={configured}
        omoVersion="5.1.180"
        models={models}
        readOnly={false}
        onUpdate={currentSave}
      />,
    );
    await expand(current);
    const currentCategories = current.getByRole("region", { name: "Categories" }).element();
    const currentAgents = current.getByRole("region", { name: "Agents" }).element();
    expect(currentCategories.querySelectorAll('[role="group"]')).toHaveLength(6);
    expect(currentAgents.querySelectorAll('[role="group"]')).toHaveLength(3);
    await expect.element(roleTrigger(current, "ultrabrain")).not.toBeInTheDocument();
    await expect.element(roleTrigger(current, "artistry")).not.toBeInTheDocument();
    await expect.element(roleTrigger(current, "writing")).not.toBeInTheDocument();
    await expect.element(roleTrigger(current, "git")).not.toBeInTheDocument();
    await expect.element(roleTrigger(current, "librarian")).not.toBeInTheDocument();
    await expect.element(roleTrigger(current, "deep")).toHaveTextContent("Other model");
    await expect
      .element(roleTrigger(current, "visual-engineering"))
      .toHaveTextContent("Vendor/Exact");
    const legacy = current.getByRole("group", { name: "Not used by OMO Native", exact: true });
    await expect.element(legacy.getByText("librarian", { exact: true })).toBeVisible();
    await current.getByRole("button", { name: "Use Automatic for explore" }).click();
    await current.getByRole("button", { name: "Apply OMO models" }).click();
    expect(currentSave).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agentModels: { librarian: "cox/Vendor/Exact" },
          categoryModels: {
            "visual-engineering": "cox/Vendor/Exact",
            deep: "cox/other",
            quick: "cox/other",
            "unspecified-low": "cox/other",
          },
          categoryReasoning: { deep: "low" },
        }),
      }),
    );

    await using previous = await render(
      <OmoSettingsSection
        instance={configured}
        omoVersion="5.1.164"
        models={models}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await expand(previous);
    expect(
      previous
        .getByRole("region", { name: "Categories" })
        .element()
        .querySelectorAll('[role="group"]'),
    ).toHaveLength(10);
    expect(
      previous.getByRole("region", { name: "Agents" }).element().querySelectorAll('[role="group"]'),
    ).toHaveLength(4);
    await expect.element(roleTrigger(previous, "ultrabrain")).toHaveTextContent("Other model");
    await expect.element(roleTrigger(previous, "librarian")).toHaveTextContent("Vendor/Exact");
    await expect.element(roleTrigger(previous, "git")).toHaveTextContent("Other model");
  });

  it("shows fallback-only retired librarian settings and keeps them unless removed", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          config: {
            ...instanceConfig,
            agentFallbacks: { librarian: ["cox/other"] },
          },
        }}
        omoVersion="5.1.180"
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expand(screen);
    const legacy = screen.getByRole("group", { name: "Not used by OMO Native", exact: true });
    await expect.element(legacy.getByText("librarian", { exact: true })).toBeVisible();
    await expect.element(legacy.getByText(/Fallback models: 1/)).toBeVisible();
    await expect.element(roleTrigger(screen, "librarian")).not.toBeInTheDocument();
    await openRole(screen, "explore");
    await page.getByRole("combobox", { name: "explore", exact: true }).selectOptions("cox/other");
    await closeRole();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agentModels: { explore: "cox/other" },
          agentFallbacks: { librarian: ["cox/other"] },
        }),
      }),
    );
  });

  it.each([
    {
      label: "unavailable model",
      fallback: "cox/gone",
      error: "Unavailable model: cox/gone",
      alert: "Clear or reassign unavailable role models before saving.",
    },
    {
      label: "unsupported thinking strength",
      fallback: { model: "cox/other", reasoning: "max" },
      error: "This thinking strength is not supported by the selected model.",
      alert: "Clear or reassign unsupported thinking strengths before saving.",
    },
  ])(
    "blocks saving an invalid retired librarian fallback ($label) and clears it when removed",
    async ({ fallback, error, alert }) => {
      setLanguagePreference("en");
      const save = vi.fn();
      await using screen = await render(
        <OmoSettingsSection
          instance={{
            ...instance,
            config: {
              ...instanceConfig,
              agentFallbacks: { librarian: [fallback] },
            },
          }}
          omoVersion="5.1.180"
          models={models}
          readOnly={false}
          onUpdate={save}
        />,
      );
      await expect.element(screen.getByRole("alert")).toHaveTextContent(alert);
      const legacy = screen.getByRole("group", { name: "Not used by OMO Native", exact: true });
      await expect.element(legacy.getByText("librarian", { exact: true })).toBeVisible();
      await expect.element(legacy.getByText(error, { exact: true })).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
      await legacy.getByRole("button", { name: "Remove librarian" }).click();
      await expect.element(legacy).not.toBeInTheDocument();
      await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeEnabled();
      await screen.getByRole("button", { name: "Apply OMO models" }).click();
      expect(save).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          config: expect.objectContaining({ agentFallbacks: {} }),
        }),
      );
    },
  );

  it("resolves current category names across models, reasoning and fallbacks before saving", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          config: {
            ...instanceConfig,
            categoryModels: { deep: "cox/Vendor/Exact", ultrabrain: "cox/other" },
            categoryReasoning: { ultrabrain: "max" },
            categoryFallbacks: { ultrabrain: ["cox/other"] },
          },
        }}
        omoVersion="5.1.180"
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expand(screen);
    const deep = screen.getByRole("group", { name: "Deep work", exact: true });
    await expect.element(roleTrigger(screen, "deep")).toHaveTextContent("Vendor/Exact");
    await expect
      .element(deep.getByText("Fallback models: 1", { exact: true }))
      .not.toBeInTheDocument();
    await openRole(screen, "deep");
    await expect
      .element(page.getByRole("combobox", { name: "deep thinking strength" }))
      .toHaveValue("");
    await closeRole();
    await openRole(screen, "quick");
    await page.getByRole("combobox", { name: "quick", exact: true }).selectOptions("cox/other");
    await closeRole();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          categoryModels: { deep: "cox/Vendor/Exact", quick: "cox/other" },
          categoryReasoning: {},
          categoryFallbacks: {},
        }),
      }),
    );
  });

  it("labels automatic roles with their official model and resets an override to Automatic", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          config: {
            ...instanceConfig,
            agentModels: { explore: "cox/astra" },
            agentReasoning: { explore: "high" },
          },
        }}
        models={officialModels}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expect
      .element(screen.getByText("Customized roles: 1. The rest choose their model automatically."))
      .toBeVisible();
    await expand(screen);
    await expect
      .element(roleTrigger(screen, "plan-reviewer"))
      .toHaveTextContent("GPT-6.3 Astra (Auto)");
    await expect
      .element(
        screen
          .getByRole("group", { name: "Plan review", exact: true })
          .getByText("plan-reviewer · gpt-6.3-astra · xhigh", { exact: true }),
      )
      .toBeVisible();
    await expect.element(roleTrigger(screen, "explore")).toHaveTextContent("GPT-6.3 Astra");
    await expect
      .element(roleTrigger(screen, "explore"))
      .toHaveAttribute("data-omo-routing-value", "custom");
    await expect
      .element(screen.getByRole("button", { name: "Use Automatic for plan-reviewer" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Use Automatic for explore" }).click();
    await expect
      .element(roleTrigger(screen, "explore"))
      .toHaveTextContent("Claude Haiku 5.5 (Auto)");
    await expect
      .element(
        screen
          .getByRole("group", { name: "Codebase search", exact: true })
          .getByText("explore · claude-haiku-5-5 · medium", { exact: true }),
      )
      .toBeVisible();
    await openRole(screen, "librarian");
    const librarian = page.getByRole("combobox", { name: "librarian", exact: true });
    expect(librarian.element().querySelector('option[value=""]')?.textContent).toBe(
      "Automatic (Claude Haiku 5.5)",
    );
    expect(
      page
        .getByRole("combobox", { name: "librarian thinking strength" })
        .element()
        .querySelector('option[value=""]')?.textContent,
    ).toBe("Automatic (medium)");
    await librarian.selectOptions("cox/astra");
    await closeRole();
    await expect.element(roleTrigger(screen, "librarian")).toHaveTextContent("GPT-6.3 Astra");
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent(
        "Unapplied changes: 3 · service binding, main model and roles save together.",
      );
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agentModels: { librarian: "cox/astra" },
          agentReasoning: {},
        }),
      }),
    );
  });

  it("shows when OMO currently runs a different model than the draft", async () => {
    setLanguagePreference("en");
    await using screen = await render(
      <OmoSettingsSection
        instance={instance}
        models={models}
        modelRouting={[
          { kind: "agent", name: "explore", effective: "cox/other", source: "override" },
          { kind: "agent", name: "librarian", effective: "cox/Vendor/Exact", source: "override" },
          { kind: "category", name: "artistry", effective: null, source: "unresolved" },
        ]}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await expand(screen);
    await expect
      .element(
        screen
          .getByRole("group", { name: "Codebase search", exact: true })
          .getByText("OMO currently uses cox/other"),
      )
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("group", { name: "Creative problem solving", exact: true })
          .getByText("OMO has not resolved a model for this role yet."),
      )
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("group", { name: "External research", exact: true })
          .getByText(/OMO currently uses/),
      )
      .not.toBeInTheDocument();
  });

  it.each([
    { width: 390, language: "en" as const },
    { width: 390, language: "zh" as const },
    { width: 1280, language: "en" as const },
  ])(
    "keeps role rows and long model names inside a $width px viewport in $language",
    async ({ width, language }) => {
      setLanguagePreference(language);
      await using _viewport = await sizedViewport(width);
      const customRole = `custom_${"a".repeat(57)}`;
      const longModels = models.map((model) => ({
        ...model,
        name: "LongModelName".repeat(40),
      }));
      await using screen = await render(
        <OmoSettingsSection
          instance={{
            ...instance,
            config: {
              ...instanceConfig,
              agentModels: { explore: "cox/other", [customRole]: "cox/other" },
            },
          }}
          models={longModels}
          readOnly={false}
          onUpdate={vi.fn()}
        />,
      );
      await screen
        .getByRole("button", {
          name: language === "zh" ? "自定义专项任务" : "Customize specialized tasks",
        })
        .click();
      const rows = Array.from(screen.container.querySelectorAll<HTMLElement>("[data-omo-role]"));
      expect(rows).toHaveLength(14);
      for (const row of rows) {
        const rowBox = row.getBoundingClientRect();
        const trigger = row.querySelector<HTMLElement>('[data-slot="popover-trigger"]')!;
        const triggerBox = trigger.getBoundingClientRect();
        expect(triggerBox.left).toBeGreaterThanOrEqual(rowBox.left - 1);
        expect(triggerBox.right).toBeLessThanOrEqual(rowBox.right + 1);
        expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
        const title = row.querySelector<HTMLElement>(
          `#${CSS.escape(row.getAttribute("aria-labelledby")!)}`,
        )!;
        if (width >= 640) {
          expect(triggerBox.left).toBeGreaterThan(title.getBoundingClientRect().right);
        } else {
          expect(triggerBox.top).toBeGreaterThan(title.getBoundingClientRect().bottom);
        }
      }
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      await page
        .elementLocator(
          screen.container.querySelector(
            '[data-omo-role="explore"] [data-slot="popover-trigger"]',
          )!,
        )
        .click();
      const popup = page.getByRole("combobox", { name: "explore", exact: true });
      await expect.element(popup).toBeVisible();
      const popupBox = popup
        .element()
        .closest('[data-slot="popover-popup"]')!
        .getBoundingClientRect();
      expect(popupBox.left).toBeGreaterThanOrEqual(0);
      expect(popupBox.right).toBeLessThanOrEqual(width);
      await closeRole();
    },
  );

  it("opens itself to unavailable selections and blocks saving until they are repaired", async () => {
    setLanguagePreference("en");
    await using _viewport = await sizedViewport(390);
    const missingModel = `cox/${"UnavailableModel".repeat(20)}`;
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          config: {
            ...instanceConfig,
            agentModels: { explore: missingModel },
            agentReasoning: { explore: "max" },
            categoryReasoning: { deep: "max" },
          },
        }}
        models={[models[1]!]}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expect.element(screen.getByText("Some roles need attention")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Hide specialized tasks" }))
      .toBeDisabled();
    await expect
      .element(
        screen
          .getByRole("group", { name: "Codebase search", exact: true })
          .getByText(`Unavailable model: ${missingModel}`),
      )
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await openRole(screen, "explore");
    await expect
      .element(page.getByRole("combobox", { name: "explore", exact: true }))
      .toHaveAttribute("aria-invalid", "true");
    await expect
      .element(page.getByRole("combobox", { name: "explore thinking strength" }))
      .toHaveAttribute("aria-invalid", "true");
    await closeRole();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    await screen.getByRole("button", { name: "Use Automatic for explore" }).click();
    await screen.getByRole("button", { name: "Use Automatic for deep" }).click();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agentModels: {},
          agentReasoning: {},
          categoryReasoning: {},
        }),
      }),
    );
  });

  it("edits an independent OMO instance through free-text role models", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    const { modelService: _binding, ...independent } = instance;
    await using screen = await render(
      <OmoSettingsSection
        instance={{ ...independent, config: { model: "vendor/native-model" } }}
        models={[]}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expand(screen);
    await expect
      .element(roleTrigger(screen, "explore"))
      .toHaveTextContent("vendor/native-model (Auto)");
    await roleTrigger(screen, "explore").click();
    const model = page.getByRole("textbox", { name: "explore", exact: true });
    await model.fill("vendor/ExactModel");
    await page.getByRole("combobox", { name: "explore thinking strength" }).selectOptions("max");
    await closeRole();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          model: "vendor/native-model",
          agentModels: { explore: "vendor/ExactModel" },
          agentReasoning: { explore: "max" },
        }),
      }),
    );
  });

  it("saves thinking strengths supported by automatic role models but not the main model", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    const config = {
      agentModels: {},
      categoryModels: {},
      agentReasoning: { "plan-consultant": "max" },
      categoryReasoning: { "unspecified-high": "max" },
    };
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          modelService: {
            serviceId: ModelServiceId.make("shared"),
            modelIds: ["gemini-4-neon", "kimi-k3", "glm-5.3"],
          },
          config,
        }}
        omoVersion="5.1.164"
        models={[
          { slug: "cox/gemini-4-neon", name: "Gemini", reasoningLevels: ["low", "high"] },
          { slug: "cox/kimi-k3", name: "Kimi", reasoningLevels: ["low", "high", "max"] },
          { slug: "cox/glm-5.3", name: "GLM", reasoningLevels: ["low", "high", "max"] },
        ]}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await screen.getByRole("switch", { name: "Subagent worktree isolation" }).click();
    const apply = screen.getByRole("button", { name: "Apply OMO models" });
    await expect.element(apply).toBeEnabled();
    await apply.click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ config: expect.objectContaining(config) }),
    );
  });

  it("blocks thinking strengths unsupported by automatic role models even when the main model supports them", async () => {
    setLanguagePreference("en");
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          config: { agentReasoning: { "plan-consultant": "max" } },
        }}
        models={[...models, { slug: "cox/kimi-k3", name: "Kimi", reasoningLevels: ["high"] }]}
        readOnly={false}
        onUpdate={vi.fn()}
      />,
    );
    await screen.getByRole("switch", { name: "Subagent worktree isolation" }).click();
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await expect.element(screen.getByText("Some roles need attention")).toBeVisible();
  });

  it("saves agent and category thinking strengths and rejects an incompatible model change", async () => {
    setLanguagePreference("en");
    let echoed = instance;
    const save = vi.fn(async (next: ProviderInstanceConfig) => {
      echoed = next;
      return true;
    });
    const section = (key: string) => (
      <OmoSettingsSection
        key={key}
        instance={echoed}
        models={models}
        readOnly={false}
        onUpdate={save}
      />
    );
    await using screen = await render(section("initial"));
    await expand(screen);
    await openRole(screen, "explore");
    await page.getByRole("combobox", { name: "explore thinking strength" }).selectOptions("high");
    await closeRole();
    await openRole(screen, "quick");
    await page.getByRole("combobox", { name: "quick thinking strength" }).selectOptions("low");
    await closeRole();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agentReasoning: { explore: "high" },
          categoryReasoning: { quick: "low" },
        }),
      }),
    );
    await screen.rerender(section("reopened"));
    await expand(screen);
    await openRole(screen, "explore");
    await expect
      .element(page.getByRole("combobox", { name: "explore thinking strength" }))
      .toHaveValue("high");
    await page.getByRole("combobox", { name: "explore", exact: true }).selectOptions("cox/other");
    await closeRole();
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Clear or reassign unsupported thinking strengths before saving.");
    await openRole(screen, "explore");
    await page.getByRole("combobox", { name: "explore thinking strength" }).selectOptions("low");
    await closeRole();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ agentReasoning: { explore: "low" } }),
      }),
    );
  });

  it("keeps saved role values through a real binding-section save echo and later discard", async () => {
    setLanguagePreference("en");
    state.services = {
      shared: decodeService({
        name: "Shared",
        baseUrl: "https://models.test/v1",
        protocols: ["openai-chat"],
        models: [{ id: "Vendor/Exact" }, { id: "other" }],
      }),
    };
    let echoed = instance;
    const save = vi.fn(async (next: ProviderInstanceConfig) => {
      echoed = next;
      return true;
    });
    const renderSection = () => (
      <ModelServiceBindingSection
        environmentId={EnvironmentId.make("test")}
        instance={echoed}
        readOnly={false}
        onUpdate={save}
      />
    );
    await using screen = await render(renderSection());
    await expand(screen);
    await openRole(screen, "explore");
    await page.getByRole("combobox", { name: "explore", exact: true }).selectOptions("cox/other");
    await closeRole();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    await screen.rerender(renderSection());
    await expect.element(screen.getByRole("status")).toHaveTextContent("Configuration saved");
    await expect.element(roleTrigger(screen, "explore")).toHaveTextContent("other");
    await screen.getByRole("button", { name: "Use Automatic for explore" }).click();
    await screen.getByRole("button", { name: "Discard changes" }).click();
    await expect
      .element(roleTrigger(screen, "explore"))
      .toHaveAttribute("data-omo-routing-value", "custom");
    expect(save).toHaveBeenCalledOnce();
  });

  it("requires an explicit choice before a dirty draft can replace changed saved assignments", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection instance={instance} models={models} readOnly={false} onUpdate={save} />,
    );
    await expand(screen);
    await openRole(screen, "explore");
    await page.getByRole("combobox", { name: "explore", exact: true }).selectOptions("cox/other");
    await closeRole();
    const external = {
      ...instance,
      config: { binaryPath: "new-binary", agentModels: { explore: "" }, categoryModels: {} },
    };
    await screen.rerender(
      <OmoSettingsSection instance={external} models={models} readOnly={false} onUpdate={save} />,
    );
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Saved OMO configuration changed elsewhere. Discard to load it, or keep this draft and apply it explicitly.",
      );
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await screen.getByRole("button", { name: "Keep my draft for review" }).click();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledWith({
      ...external,
      config: {
        binaryPath: "new-binary",
        agentModels: { explore: "cox/other" },
        categoryModels: {},
        agentReasoning: {},
        categoryReasoning: {},
      },
    });
  });

  it("keeps a failed save editable and marks saved only after a successful retry", async () => {
    setLanguagePreference("en");
    const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await using screen = await render(
      <OmoSettingsSection instance={instance} models={models} readOnly={false} onUpdate={save} />,
    );
    await expand(screen);
    await openRole(screen, "explore");
    await page.getByRole("combobox", { name: "explore", exact: true }).selectOptions("cox/other");
    await closeRole();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Configuration was not saved. Your draft is preserved.");
    await expect.element(roleTrigger(screen, "explore")).toHaveTextContent("Other model");
    await screen.getByRole("button", { name: "Retry saving" }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Configuration saved");
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("follows saved updates when clean and preserves a dirty draft until it is discarded", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection instance={instance} models={models} readOnly={false} onUpdate={save} />,
    );
    await expand(screen);
    const external = {
      ...instance,
      config: {
        binaryPath: "custom-omo",
        agentModels: { explore: "cox/other" },
        categoryModels: {},
        agentReasoning: {},
        categoryReasoning: {},
      },
    };
    await screen.rerender(
      <OmoSettingsSection instance={external} models={models} readOnly={false} onUpdate={save} />,
    );
    await expect.element(roleTrigger(screen, "explore")).toHaveTextContent("Other model");
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await screen.getByRole("button", { name: "Use Automatic for explore" }).click();
    await screen.rerender(
      <OmoSettingsSection instance={instance} models={models} readOnly={false} onUpdate={save} />,
    );
    await expect
      .element(roleTrigger(screen, "explore"))
      .toHaveAttribute("data-omo-routing-value", "automatic");
    await screen.getByRole("button", { name: "Discard changes" }).click();
    await expect.element(roleTrigger(screen, "explore")).toHaveTextContent("Vendor/Exact");
    expect(save).not.toHaveBeenCalled();
  });

  it("repairs unavailable main and role selections together in one settings update", async () => {
    setLanguagePreference("en");
    const serviceId = ModelServiceId.make("shared");
    state.services = {
      [serviceId]: decodeService({
        name: "Shared",
        baseUrl: "https://models.test/v1",
        protocols: ["openai-chat"],
        models: [{ id: "Vendor/Exact", available: false }, { id: "other" }],
      }),
    };
    const current = {
      ...instance,
      modelService: { serviceId, modelIds: [], defaultModel: "Vendor/Exact" },
    };
    const save = vi.fn();
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={EnvironmentId.make("test")}
        instance={current}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expect
      .element(screen.getByRole("combobox", { name: "Default model", exact: true }))
      .toHaveValue("Vendor/Exact");
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await screen.getByRole("combobox", { name: "Default model", exact: true }).selectOptions("");
    await screen.getByRole("button", { name: "Use Automatic for explore" }).click();
    expect(save).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...current,
      modelService: { serviceId, modelIds: [] },
      config: {
        binaryPath: "custom-omo",
        agentModels: {},
        categoryModels: {},
        agentReasoning: {},
        categoryReasoning: {},
      },
    });
  });

  it("saves category models and custom role names, keeping custom roles on reset", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection instance={instance} models={models} readOnly={false} onUpdate={save} />,
    );
    await expand(screen);
    await openRole(screen, "deep");
    const deep = page.getByRole("combobox", { name: "deep", exact: true });
    expect([...deep.element().querySelectorAll("option")].map((option) => option.value)).toEqual([
      "",
      "cox/Vendor/Exact",
      "cox/other",
    ]);
    await deep.selectOptions("cox/other");
    await closeRole();
    await screen.getByRole("textbox", { name: "Agents role name" }).fill("custom_agent");
    await screen
      .getByRole("region", { name: "Agents" })
      .getByRole("button", { name: "Add role", exact: true })
      .click();
    await openRole(screen, "custom_agent");
    await page
      .getByRole("combobox", { name: "custom_agent", exact: true })
      .selectOptions("cox/Vendor/Exact");
    await closeRole();
    await screen.getByRole("button", { name: "Use Automatic for custom_agent" }).click();
    await expect.element(roleTrigger(screen, "custom_agent")).toBeVisible();
    await openRole(screen, "custom_agent");
    await page
      .getByRole("combobox", { name: "custom_agent", exact: true })
      .selectOptions("cox/other");
    await closeRole();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledWith({
      ...instance,
      config: {
        binaryPath: "custom-omo",
        agentModels: { explore: "cox/Vendor/Exact", custom_agent: "cox/other" },
        categoryModels: { deep: "cox/other" },
        agentReasoning: {},
        categoryReasoning: {},
      },
    });
  });

  it("shows legacy deep-low and deep-high settings as the deep role and saves them as deep", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          config: {
            ...instanceConfig,
            categoryModels: { "deep-low": "cox/other", "deep-high": "cox/Vendor/Exact" },
            categoryReasoning: { "deep-high": "low" },
            categoryFallbacks: { "deep-low": ["cox/Vendor/Exact"] },
          },
        }}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expect
      .element(screen.getByText("Customized roles: 2. The rest choose their model automatically."))
      .toBeVisible();
    await expand(screen);
    await expect.element(roleTrigger(screen, "deep")).toHaveTextContent("Other model");
    await expect.element(roleTrigger(screen, "deep-low")).not.toBeInTheDocument();
    await expect.element(roleTrigger(screen, "deep-high")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await screen.getByRole("button", { name: "Use Automatic for explore" }).click();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agentModels: {},
          categoryModels: { deep: "cox/other" },
          categoryReasoning: { deep: "low" },
          categoryFallbacks: { deep: ["cox/Vendor/Exact"] },
        }),
      }),
    );
  });

  it("removes legacy deep keys when the deep role is reset", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          config: {
            ...instanceConfig,
            categoryModels: { "deep-low": "cox/other", quick: "cox/other" },
            categoryReasoning: { "deep-high": "low" },
          },
        }}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expand(screen);
    await screen.getByRole("button", { name: "Use Automatic for deep" }).click();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          categoryModels: { quick: "cox/other" },
          categoryReasoning: {},
        }),
      }),
    );
  });

  it("validates custom role names and keeps raw content while changing interface language", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection instance={instance} models={models} readOnly={false} onUpdate={save} />,
    );
    await expand(screen);
    const agents = screen.getByRole("region", { name: "Agents" });
    await screen.getByRole("textbox", { name: "Agents role name" }).fill("../explore");
    await expect
      .element(agents.getByRole("button", { name: "Add role", exact: true }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Use a unique role name starting with a letter, followed by letters, digits, underscores or hyphens (up to 64 characters).",
      );
    await screen.getByRole("textbox", { name: "Agents role name" }).fill("explore");
    await expect
      .element(agents.getByRole("button", { name: "Add role", exact: true }))
      .toBeDisabled();
    await act(() => setLanguagePreference("zh"));
    await expect.element(screen.getByRole("button", { name: "应用 OMO 模型" })).toBeVisible();
    await expect
      .element(screen.getByRole("group", { name: "代码库搜索", exact: true }))
      .toBeVisible();
    expect(screen.container.textContent).toContain("Vendor/Exact");
    expect(screen.container.textContent).toContain("explore");
    await act(() => setLanguagePreference("en"));
    expect(save).not.toHaveBeenCalled();
  });

  it("disables all role editing for read-only settings", async () => {
    setLanguagePreference("en");
    await using screen = await render(
      <OmoSettingsSection instance={instance} models={models} readOnly onUpdate={vi.fn()} />,
    );
    await expand(screen);
    await expect.element(screen.getByText("These settings are read-only.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Use Automatic for explore" }))
      .not.toBeInTheDocument();
    await openRole(screen, "explore");
    await expect
      .element(page.getByRole("combobox", { name: "explore", exact: true }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("combobox", { name: "explore thinking strength" }))
      .toBeDisabled();
    await closeRole();
    await expect
      .element(screen.getByRole("textbox", { name: "Agents role name" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Apply OMO models" }))
      .not.toBeInTheDocument();
  });

  it("persists selected fallback models, nesting depth, and worktree isolation", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection instance={instance} models={models} readOnly={false} onUpdate={save} />,
    );
    await expand(screen);
    await openRole(screen, "explore");
    await page.getByRole("combobox", { name: "Add fallback model" }).selectOptions("cox/other");
    await closeRole();
    await expect
      .element(
        screen
          .getByRole("group", { name: "Codebase search", exact: true })
          .getByText("Fallback models: 1"),
      )
      .toBeVisible();
    await screen.getByRole("combobox", { name: "Subagent nesting depth" }).click();
    await page.getByRole("option", { name: "3", exact: true }).click();
    await screen.getByRole("switch", { name: "Subagent worktree isolation" }).click();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agentFallbacks: { explore: ["cox/other"] },
          taskMaxDepth: 3,
          taskWorktreeIsolation: true,
        }),
      }),
    );
  });

  it("configures default model thinking strength and per-fallback thinking strengths with capability guards", async () => {
    setLanguagePreference("en");
    await using _viewport = await sizedViewport(390);
    state.services = {
      shared: decodeService({
        name: "Shared",
        baseUrl: "https://models.test/v1",
        protocols: ["openai-responses"],
        models: [
          {
            id: "Vendor/Exact",
            capabilities: {
              optionDescriptors: [
                {
                  id: "reasoningEffort",
                  label: "Reasoning",
                  type: "select",
                  options: [
                    { id: "low", label: "Low" },
                    { id: "high", label: "High" },
                    { id: "max", label: "Max" },
                  ],
                },
              ],
            },
          },
          {
            id: "other",
            capabilities: {
              optionDescriptors: [
                {
                  id: "reasoningEffort",
                  label: "Reasoning",
                  type: "select",
                  options: [
                    { id: "none", label: "Off" },
                    { id: "low", label: "Low" },
                  ],
                },
              ],
            },
          },
        ],
      }),
    };
    const save = vi.fn(async () => true);
    await using screen = await render(
      <ModelServiceBindingSection
        environmentId={EnvironmentId.make("test")}
        instance={instance}
        readOnly={false}
        onUpdate={save}
      />,
    );
    const defaultModelSelect = screen.getByRole("combobox", { name: "Default model" });
    const defaultReasoningSelect = screen.getByRole("combobox", {
      name: "Default thinking strength",
    });
    await defaultModelSelect.selectOptions("Vendor/Exact");
    await defaultReasoningSelect.selectOptions("high");
    await expect.element(defaultReasoningSelect).toHaveValue("high");
    await expand(screen);
    await openRole(screen, "librarian");
    expect(
      page
        .getByRole("combobox", { name: "librarian thinking strength" })
        .element()
        .querySelector('option[value=""]')?.textContent,
    ).toBe("Automatic (high)");
    await closeRole();
    await defaultModelSelect.selectOptions("other");
    await expect.element(defaultReasoningSelect).toHaveValue("");
    await defaultModelSelect.selectOptions("Vendor/Exact");
    await defaultReasoningSelect.selectOptions("high");
    await openRole(screen, "explore");
    await page.getByRole("combobox", { name: "Add fallback model" }).selectOptions("cox/other");
    await page
      .getByRole("combobox", { name: "explore fallback other thinking strength" })
      .selectOptions("low");
    await closeRole();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        modelService: expect.objectContaining({
          defaultModel: "Vendor/Exact",
          defaultReasoning: "high",
        }),
        config: expect.objectContaining({
          agentFallbacks: { explore: [{ model: "cox/other", reasoning: "low" }] },
        }),
      }),
    );
    await screen.rerender(
      <ModelServiceBindingSection
        environmentId={EnvironmentId.make("test")}
        instance={{
          ...instance,
          config: {
            ...instanceConfig,
            agentFallbacks: { explore: [{ model: "cox/other", reasoning: "max" }] },
          },
        }}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Clear or reassign unsupported thinking strengths before saving.");
    await expect
      .element(
        screen
          .getByRole("group", { name: "Codebase search", exact: true })
          .getByText("Fallback models need attention"),
      )
      .toBeVisible();
  });

  it("lists saved legacy agents separately and removes them only from the draft", async () => {
    setLanguagePreference("en");
    const save = vi.fn();
    await using screen = await render(
      <OmoSettingsSection
        instance={{
          ...instance,
          config: {
            ...instanceConfig,
            agentModels: { ...instanceConfig.agentModels, sisyphus: "cox/other" },
            agentReasoning: { sisyphus: "low" },
          },
        }}
        models={models}
        readOnly={false}
        onUpdate={save}
      />,
    );
    await expand(screen);
    const legacy = screen.getByRole("group", { name: "Not used by OMO Native", exact: true });
    await expect.element(legacy.getByText("sisyphus", { exact: true })).toBeVisible();
    await expect.element(roleTrigger(screen, "sisyphus")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Apply OMO models" })).toBeDisabled();
    await legacy.getByRole("button", { name: "Remove sisyphus" }).click();
    await expect.element(legacy).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Apply OMO models" }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        config: expect.objectContaining({
          agentModels: { explore: "cox/Vendor/Exact" },
          agentReasoning: {},
        }),
      }),
    );
  });
});
