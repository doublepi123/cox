import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { AlertDialogFooter } from "./alert-dialog";
import { Button } from "./button";
import { DialogFooter } from "./dialog";

it.each([AlertDialogFooter, DialogFooter])(
  "keeps long actions inside a narrow footer",
  async (Footer) => {
    await page.viewport(800, 600);
    await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(414, 896) };
    await using screen = await render(
      <section style={{ width: 360 }}>
        <Footer>
          <Button>Cancelar</Button>
          <Button>Reverter arquivos também</Button>
          <Button>Reverter e manter as alterações</Button>
        </Footer>
      </section>,
    );
    const footer = screen.container.querySelector("section")!.getBoundingClientRect();
    const buttons = [...screen.container.querySelectorAll("button")];
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      const bounds = button.getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(footer.left - 1);
      expect(bounds.right).toBeLessThanOrEqual(footer.right + 1);
    }
  },
);
