import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { UsageProviderSettings } from "./UsageProviderSettings";

it("offers both source kinds in one menu without overflowing narrow settings", async () => {
  await using screen = await render(
    <div style={{ width: 200 }}>
      <UsageProviderSettings
        environmentId={EnvironmentId.make("local")}
        environmentLabel="This machine"
        sources={{}}
        readOnly={false}
      />
    </div>,
  );
  const add = screen.getByRole("button", { name: "Add source" });
  const trigger = add.element().getBoundingClientRect();
  const container = screen.container.firstElementChild!.getBoundingClientRect();
  expect(trigger.left).toBeGreaterThanOrEqual(container.left);
  expect(trigger.right).toBeLessThanOrEqual(container.right);
  await add.click();
  const hub = page
    .getByRole("menuitem", { name: /CLIProxyAPI hub/ })
    .element()
    .getBoundingClientRect();
  const http = page
    .getByRole("menuitem", { name: /HTTP quota source/ })
    .element()
    .getBoundingClientRect();
  expect(http.top).toBeGreaterThanOrEqual(hub.bottom);
  for (const rect of [hub, http]) {
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(document.documentElement.clientWidth);
  }
  expect(Math.abs(hub.right - http.right)).toBeLessThan(1);
});
