import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { SettingsRow } from "./settingsLayout";

it("names an unavailable setting's control and explains why it is locked", async () => {
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => undefined}>
      <SettingsRow
        title="Auto-archive"
        serverScoped
        control={
          <button type="button" aria-label="Toggle auto-archive">
            Toggle
          </button>
        }
      />
    </SettingsScopeProvider>,
  );
  const locked = screen.getByRole("group", { name: "Auto-archive" });
  await expect.element(locked).toHaveAttribute("aria-disabled", "true");
  await expect
    .element(locked)
    .toHaveAccessibleDescription(
      /^(Reconnect the selected environment|Connect to the local Cox server) to change this setting\.$/,
    );
});
