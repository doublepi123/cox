import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";
import { AlertDialog, AlertDialogPopup, AlertDialogTitle } from "./alert-dialog";
import { Dialog, DialogPopup, DialogTitle } from "./dialog";

it("leaves the desktop title bar draggable over an expanded image", async () => {
  document.documentElement.style.setProperty("--native-titlebar-height", "28px");
  try {
    await using _screen = await render(
      <Dialog open>
        <DialogPopup variant="media" surface="image" showCloseButton={false}>
          <DialogTitle>Screenshot</DialogTitle>
        </DialogPopup>
      </Dialog>,
    );
    const viewport = document.querySelector<HTMLElement>("[data-slot=dialog-viewport]")!;
    const strip = viewport.querySelector<HTMLElement>("[data-slot=dialog-titlebar-drag]");
    expect(strip).not.toBeNull();
    expect(strip!.getBoundingClientRect().height).toBe(28);
    expect(strip!.getBoundingClientRect().top).toBe(0);
  } finally {
    document.documentElement.style.removeProperty("--native-titlebar-height");
  }
});

it("keeps a confirmation clickable over a desktop window drag region", async () => {
  await using _screen = await render(
    <AlertDialog open>
      <AlertDialogPopup>
        <AlertDialogTitle>Discard changes?</AlertDialogTitle>
      </AlertDialogPopup>
    </AlertDialog>,
  );
  const viewport = document.querySelector<HTMLElement>("[data-slot=alert-dialog-viewport]")!;
  expect(viewport.className).toContain("[-webkit-app-region:no-drag]");
});
