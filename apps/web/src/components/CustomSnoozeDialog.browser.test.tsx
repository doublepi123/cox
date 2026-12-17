import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { CustomSnoozeDialog } from "./CustomSnoozeDialog";

it("wraps Edit snooze options inside a narrow snooze dialog", async () => {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(200, 700);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  await using screen = await render(<CustomSnoozeDialog />);
  const button = screen.getByRole("button", { name: "Edit snooze options" });
  await expect.element(button).toBeVisible();
  const element = button.element() as HTMLElement;
  const footer = element.closest<HTMLElement>('[data-slot="dialog-footer"]')!;
  expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(
    footer.getBoundingClientRect().right + 0.5,
  );
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
});
