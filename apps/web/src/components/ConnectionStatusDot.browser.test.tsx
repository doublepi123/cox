import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import "../index.css";
import { ConnectionStatusDot } from "./ConnectionStatusDot";
import { SharedTooltipProvider } from "./ui/shared-tooltip";

it("shows the connection status focus ring after Tab", async () => {
  await using screen = await render(
    <SharedTooltipProvider>
      <ConnectionStatusDot tooltipText="Connected" dotClassName="bg-green-500" />
    </SharedTooltipProvider>,
  );
  const dot = screen.getByRole("button", { name: "Connected" });
  await userEvent.keyboard("{Tab}");
  await expect.element(dot).toHaveFocus();
  expect(dot.element().matches(":focus-visible")).toBe(true);
  expect(getComputedStyle(dot.element()).boxShadow).not.toBe("none");
});
