import { render } from "../../../test/render";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import type { ScopedSettingsPatch } from "./scopedSettings";

const state = vi.hoisted(() => ({
  workflowsEnabled: true,
  mixed: false,
  environment: { environmentId: "laptop" } as {
    readonly environmentId: string;
  } | null,
  updateSettings: vi.fn<(patch: ScopedSettingsPatch) => void>(),
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: <T = typeof DEFAULT_UNIFIED_SETTINGS,>(
    selector?: (settings: typeof DEFAULT_UNIFIED_SETTINGS) => T,
  ) => {
    const settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      workflowsEnabled: state.workflowsEnabled,
    };
    return selector ? selector(settings) : (settings as T);
  },
  useScopedSettingsMixed: () => state.mixed,
  useUpdateScopedSettings: () => state.updateSettings,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsRow: ({ control }) => <div>{control}</div>,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: () => ({ environment: state.environment }) as never,
}));

import { WorkflowSettings, WorkflowSkippedRunsRow } from "./WorkflowSettings";

describe("WorkflowsRow", () => {
  it("opens workflows on the settings environment when workflows are on", async () => {
    state.workflowsEnabled = true;
    state.mixed = false;
    state.environment = { environmentId: "laptop" };
    state.updateSettings.mockReset();
    await using screen = await render(<WorkflowSettings />);

    const open = screen.getByRole("link", { name: "Open workflows" });
    await expect.element(open).toHaveAttribute("href", "/workflows?env=laptop");
    await expect.element(screen.getByRole("switch", { name: "Workflows" })).toBeChecked();
  });

  it("does not offer Open workflows while workflows are off", async () => {
    state.workflowsEnabled = false;
    state.mixed = false;
    state.environment = { environmentId: "laptop" };
    await using screen = await render(<WorkflowSettings />);

    await expect.element(screen.getByRole("switch", { name: "Workflows" })).not.toBeChecked();
    await expect
      .element(screen.getByRole("link", { name: "Open workflows" }))
      .not.toBeInTheDocument();
  });
});

describe("WorkflowSkippedRunsRow", () => {
  it("saves the number of skipped runs kept when the field is left", async () => {
    state.workflowsEnabled = true;
    state.mixed = false;
    state.updateSettings.mockReset();
    await using _screen = await render(<WorkflowSkippedRunsRow />, { router: false });

    const field = page.getByRole("textbox", { name: "Skipped runs kept" });
    await expect.element(field).toHaveValue("500");
    await userEvent.clear(field);
    await userEvent.type(field, "50");
    await userEvent.tab();
    expect(state.updateSettings).toHaveBeenCalledWith({ workflowSkippedRunsKept: 50 });
  });

  it("saves to every target when they hold different numbers, even the first one's", async () => {
    state.workflowsEnabled = true;
    state.mixed = true;
    state.updateSettings.mockReset();
    await using _screen = await render(<WorkflowSkippedRunsRow />, { router: false });

    const field = page.getByRole("textbox", { name: "Skipped runs kept" });
    await expect.element(field).toHaveValue("");
    await expect.element(field).toHaveAttribute("placeholder", "Mixed");
    await userEvent.type(field, "500");
    await userEvent.tab();
    expect(state.updateSettings).toHaveBeenCalledWith({ workflowSkippedRunsKept: 500 });
  });

  it("shows nothing while workflows are off", async () => {
    state.workflowsEnabled = false;
    await using screen = await render(<WorkflowSkippedRunsRow />, { router: false });
    expect(screen.container.textContent).toBe("");
  });
});
