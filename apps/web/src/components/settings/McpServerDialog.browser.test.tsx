import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { useMcpServerDialog } from "./McpServerDialog";

function OpenAddDialog() {
  const mcp = useMcpServerDialog({ environmentId: EnvironmentId.make("local"), names: new Set() });
  return (
    <>
      <button type="button" onClick={mcp.add}>
        Open
      </button>
      {mcp.dialog}
    </>
  );
}

it("keeps Environment variables and Add variable inside a narrow window", async () => {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(240, 700);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  await using screen = await render(<OpenAddDialog />);
  await screen.getByRole("button", { name: "Open" }).click();
  const button = screen.getByRole("button", { name: "Add variable" });
  await expect.element(button).toBeVisible();
  const panel = (button.element() as HTMLElement).closest<HTMLElement>(
    '[data-slot="dialog-panel"]',
  )!;
  const row = (button.element() as HTMLElement).parentElement!.getBoundingClientRect();
  expect(button.element().getBoundingClientRect().right).toBeLessThanOrEqual(row.right + 0.5);
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
});
