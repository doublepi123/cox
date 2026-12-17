import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Button } from "./button";

import "~/index.css";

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

it("shows a keyboard focus ring that differs from the primary button fill", async () => {
  await using screen = await render(<Button>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" });
  await userEvent.keyboard("{Tab}");
  await expect.element(button).toHaveFocus();
  const element = button.element() as HTMLElement;
  const fill = pixel(getComputedStyle(element).backgroundColor);
  await expect.poll(() => focusRingPixel(element)).not.toBeNull();
  await expect.poll(() => focusRingPixel(element)).not.toBe(fill);
});
