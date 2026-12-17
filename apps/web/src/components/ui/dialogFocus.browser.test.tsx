import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";
import { Button } from "./button";
import { Dialog, DialogPopup, DialogTitle } from "./dialog";

function SettingsRow() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Edit name</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <DialogTitle>Edit name</DialogTitle>
          <input aria-label="Name" autoFocus />
        </DialogPopup>
      </Dialog>
    </>
  );
}

it("returns focus to the button that opened a controlled dialog", async () => {
  await using screen = await render(<SettingsRow />);
  const opener = screen.getByRole("button", { name: "Edit name" });
  await opener.click();
  await expect.element(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
  await expect.element(opener).toHaveFocus();
});
