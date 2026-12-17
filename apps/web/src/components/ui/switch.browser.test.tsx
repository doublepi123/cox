import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Switch } from "./switch";

import "~/index.css";

it("can set a mixed switch off when the environment dropped the previous change", async () => {
  const onCheckedChange = vi.fn();
  await using screen = await render(
    <Switch aria-label="Auto-pull" checked={false} mixed onCheckedChange={onCheckedChange} />,
  );
  const toggle = screen.getByRole("switch", { name: "Auto-pull" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "mixed");
  await userEvent.click(toggle);
  await userEvent.click(toggle);
  expect(onCheckedChange.mock.calls.map(([checked]) => checked)).toEqual([true, false]);
});

function pixel(color: string) {
  const context = document.createElement("canvas").getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return Array.from(context.getImageData(0, 0, 1, 1).data).join(",");
}

function focusRingPixel(element: HTMLElement) {
  const ring = getComputedStyle(element)
    .boxShadow.split(/,(?![^(]*\))/)
    .find((part) => part.includes("inset") && part.includes("0px 0px 0px 3px"));
  const color = ring?.match(/(?:rgba?|oklch|oklab|color)\([^)]*\)/)?.[0];
  return color ? pixel(color) : null;
}

it("shows a keyboard focus ring that differs from the checked switch fill", async () => {
  await using screen = await render(<Switch aria-label="Auto-pull" checked />);
  const toggle = screen.getByRole("switch", { name: "Auto-pull" });
  await userEvent.keyboard("{Tab}");
  await expect.element(toggle).toHaveFocus();
  const element = toggle.element() as HTMLElement;
  const fill = pixel(getComputedStyle(element).backgroundColor);
  await expect.poll(() => focusRingPixel(element)).not.toBeNull();
  await expect.poll(() => focusRingPixel(element)).not.toBe(fill);
});
