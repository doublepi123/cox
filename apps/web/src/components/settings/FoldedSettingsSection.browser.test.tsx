import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { Switch } from "../ui/switch";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { searchableSetting } from "./settingsSearch";
import { SettingsPageContainer, SettingsRow } from "./settingsLayout";

const state = vi.hoisted(() => ({
  searchTargetId: null as string | null,
  listeners: new Set<() => void>(),
}));

vi.mock(import("./settingsLayout"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useSettingsSearchTargetId: () => {
      const simulatedTargetId = useSyncExternalStore(
        (listener) => {
          state.listeners.add(listener);
          return () => state.listeners.delete(listener);
        },
        () => state.searchTargetId,
      );
      return simulatedTargetId ?? actual.useSettingsSearchTargetId();
    },
  };
});

function setSearchTarget(id: string | null) {
  state.searchTargetId = id;
  for (const listener of state.listeners) listener();
}

describe("FoldedSettingsSection", () => {
  it("reopens on a repeat jump after the user folded it", async () => {
    setSearchTarget(null);
    await using screen = await render(
      <FoldedSettingsSection id="advanced" title="Advanced">
        <div>Folded body</div>
      </FoldedSettingsSection>,
    );
    const trigger = screen.getByRole("button", { name: "Advanced" });
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");

    await act(() => setSearchTarget("advanced"));
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
    await act(() => setSearchTarget(null));

    await trigger.click();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");

    await act(() => setSearchTarget("advanced"));
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("opens and focuses a deep-linked descendant named in targetIds", async () => {
    setSearchTarget(null);
    const legacyPlanMode = searchableSetting("legacy-plan-mode");
    await using screen = await render(
      <SettingsPageContainer>
        <FoldedSettingsSection
          id="legacy-features"
          title="Legacy"
          headerPlacement="outside"
          targetIds={[legacyPlanMode.id]}
        >
          <SettingsRow {...legacyPlanMode} control={<Switch aria-label={legacyPlanMode.title} />} />
        </FoldedSettingsSection>
      </SettingsPageContainer>,
      { router: "/settings/chat#legacy-plan-mode" },
    );

    await expect.element(screen.getByRole("heading", { name: legacyPlanMode.title })).toBeVisible();
    await expect.element(screen.getByRole("switch", { name: legacyPlanMode.title })).toBeVisible();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen
          .getByRole("heading", { name: legacyPlanMode.title })
          .element()
          .closest('[data-slot="settings-row"]'),
      ),
    );
  });
});
