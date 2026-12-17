import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { UsageProviderSettings } from "./UsageProviderSettings";

it("wraps Add hub and Add HTTP source to the end of a narrow Settings window", async () => {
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
  const hub = screen.getByRole("button", { name: "Add hub" }).element().getBoundingClientRect();
  const http = screen
    .getByRole("button", { name: "Add HTTP source" })
    .element()
    .getBoundingClientRect();
  const container = screen.container.firstElementChild!.getBoundingClientRect();
  expect(http.top).toBeGreaterThanOrEqual(hub.bottom);
  for (const rect of [hub, http]) {
    expect(rect.left).toBeGreaterThanOrEqual(container.left);
    expect(rect.right).toBeLessThanOrEqual(container.right);
  }
  expect(Math.abs(hub.right - http.right)).toBeLessThan(1);
});
