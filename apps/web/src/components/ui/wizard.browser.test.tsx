import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { Button } from "./button";
import { Dialog } from "./dialog";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "./wizard";

it("keeps a tall wizard's actions on screen and scrolls only its panel", async () => {
  await page.viewport(390, 640);
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(414, 896) };
  await using _screen = await render(
    <Dialog open>
      <WizardPopup size="wide">
        <WizardHeader title="Add provider" />
        <WizardPanel>
          {Array.from({ length: 40 }, (_, index) => (
            <p key={index}>Setting {index}</p>
          ))}
        </WizardPanel>
        <WizardFooter>
          <Button>Add instance</Button>
        </WizardFooter>
      </WizardPopup>
    </Dialog>,
  );

  const action = page.getByRole("button", { name: "Add instance" });
  await expect.element(action).toBeVisible();
  const popup = document.querySelector<HTMLElement>("[data-slot=dialog-popup]")!;
  const popupBounds = popup.getBoundingClientRect();
  const actionBounds = action.element().getBoundingClientRect();
  expect(popupBounds.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
  expect(actionBounds.bottom).toBeLessThanOrEqual(popupBounds.bottom + 1);

  const scrollers = [
    ...popup.querySelectorAll<HTMLElement>("[data-slot=scroll-area-viewport]"),
  ].filter((viewport) => viewport.scrollHeight > viewport.clientHeight);
  expect(scrollers).toHaveLength(1);
  expect(scrollers[0]!.closest("[data-slot=dialog-panel]")).not.toBeNull();
});
