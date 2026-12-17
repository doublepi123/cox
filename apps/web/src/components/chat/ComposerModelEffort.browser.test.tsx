import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent, page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { DockedPickerContext, ProviderModelPicker } from "./ProviderModelPicker";
import { ComposerEffortColumn } from "./ComposerModelEffort";
import type { TraitsSelectionInput } from "./TraitsPicker";

// Shaped like Devin over ACP: its session mode comes first, and its reasoning id is its own.
const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "fusion",
    name: "Fusion (Claude Opus 5.5 Medium + SWE-2 High)",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "mode",
          label: "Session Mode",
          type: "select",
          currentValue: "bypass",
          options: [
            { id: "code", label: "Code" },
            { id: "plan", label: "Plan" },
            { id: "bypass", label: "Bypass Permissions" },
          ],
        },
        {
          id: "thought_level",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        {
          id: "speed",
          label: "Speed",
          type: "select",
          currentValue: "standard",
          options: [
            { id: "standard", label: "Standard" },
            { id: "fast", label: "Fast" },
          ],
        },
        { id: "auto_approve", label: "Auto-approve tools", type: "boolean", currentValue: false },
      ],
    }),
  },
];

function traitsInput(
  modelOptions: ReadonlyArray<ProviderOptionSelection>,
  onModelOptionsChange: (next: ReadonlyArray<ProviderOptionSelection> | undefined) => void,
): TraitsSelectionInput {
  return {
    provider: ProviderDriverKind.make("acpRegistry"),
    instanceId: ProviderInstanceId.make("devin"),
    models,
    model: "fusion",
    planModeEnabled: false,
    modelOptions,
    onModelOptionsChange,
  };
}

function Column() {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const traits = traitsInput(options, (next) => setOptions(next ?? []));
  return (
    <>
      <div data-model-picker-effort>
        <ComposerEffortColumn traits={traits} />
      </div>
    </>
  );
}

it("hides an unavailable model's name in the effort header", async () => {
  const traits: TraitsSelectionInput = {
    provider: ProviderDriverKind.make("codex"),
    instanceId: ProviderInstanceId.make("codex"),
    models,
    model: "retired-model",
    planModeEnabled: false,
    modelOptions: [{ id: "reasoningEffort", value: "high" }],
    onModelOptionsChange: () => {},
  };
  await using screen = await render(
    <DockedPickerContext value={{ modelLabel: "Retired Model Label", layout: "popover" }}>
      <ComposerEffortColumn traits={traits} />
    </DockedPickerContext>,
    { router: false },
  );
  await expect.element(screen.getByText("Effort", { exact: false }).first()).toBeVisible();
  expect(screen.container.textContent).not.toContain("Retired Model Label");
});

it("focuses a reasoning level by its first letter without selecting it", async () => {
  await using screen = await render(<Column />, { router: false }); // no routes involved
  await userEvent.tab();
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("l");
  await expect.element(screen.getByRole("radio", { name: "Low" })).toHaveFocus();
  await expect
    .element(screen.getByRole("radio", { name: "Medium" }))
    .toHaveAttribute("aria-checked", "true");
  for (const key of ["{Control>}h{/Control}", "{Meta>}h{/Meta}", "{Alt>}h{/Alt}", "{Delete}"]) {
    await userEvent.keyboard(key);
    await expect.element(screen.getByRole("radio", { name: "Low" })).toHaveFocus();
  }
  await userEvent.keyboard("H");
  await expect.element(screen.getByRole("radio", { name: "High" })).toHaveFocus();
  // Wraps past the last level back to the first match.
  await userEvent.keyboard("m");
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("h{Enter}");
  await expect
    .element(screen.getByRole("radio", { name: "High" }))
    .toHaveAttribute("aria-checked", "true");
});

it("closes an open option side menu when a model jump shortcut moves focus to effort", async () => {
  const instanceId = ProviderInstanceId.make("devin");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: "Devin",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models,
      slashCommands: [],
      skills: [],
    },
  ]);
  const modelOptions = new Map(entries.map((entry) => [entry.instanceId, entry.models]));
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "ctrl+1", command: "modelPicker.jump.1", when: "modelPickerOpen" },
  ]);

  function Picker() {
    const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
    const traits = traitsInput(options, (next) => setOptions(next ?? []));
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model="fusion"
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={modelOptions}
        keybindings={keybindings}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={() => {}}
        effortColumn={<ComposerEffortColumn traits={traits} />}
      />
    );
  }

  await using screen = await render(<Picker />);
  await userEvent.click(screen.getByRole("button", { name: "Choose model" }));
  await expect.element(page.getByPlaceholder("Search models...")).toHaveFocus();

  const sessionMode = page.getByRole("button", { name: "Session Mode: Bypass Permissions" });
  await userEvent.click(sessionMode);
  const bypass = page.getByRole("menuitemradio", { name: "Bypass Permissions" });
  await expect.element(bypass).toHaveFocus();

  await userEvent.keyboard("{ArrowUp}");
  await expect.element(page.getByRole("menuitemradio", { name: "Plan" })).toHaveFocus();

  await userEvent.click(sessionMode);
  await expect.element(bypass).not.toBeInTheDocument();

  await userEvent.click(sessionMode);
  await expect.element(bypass).toHaveFocus();

  await userEvent.tab();
  await expect.element(bypass).not.toBeInTheDocument();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();

  await userEvent.click(sessionMode);
  await expect.element(bypass).toHaveFocus();

  await userEvent.keyboard("{Control>}1{/Control}");
  await expect.element(bypass).not.toBeInTheDocument();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
});
