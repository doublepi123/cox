import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ComposerAttachButton } from "./ComposerAttachmentStrip";

it("opens the Files and Folder menu with a mouse click and picks a folder", async () => {
  const onPickFolder = vi.fn();
  await using screen = await render(
    <ComposerAttachButton
      addComposerAttachments={vi.fn()}
      focusComposer={vi.fn()}
      onPickFolder={onPickFolder}
    />,
  );
  using clickFiles = vi.spyOn(screen.container.querySelector("input")!, "click");
  await userEvent.click(page.getByRole("button", { name: "Attach files or a folder" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Folder…" }));
  expect(onPickFolder).toHaveBeenCalledOnce();
  expect(clickFiles).not.toHaveBeenCalled();
});
