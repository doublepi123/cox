import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { setLanguagePreference } from "~/i18n";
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

it("uses the app language for the folder menu", async () => {
  setLanguagePreference("zh");
  using _locale = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const onPickFolder = vi.fn();
  await using _screen = await render(
    <ComposerAttachButton
      addComposerAttachments={vi.fn()}
      focusComposer={vi.fn()}
      onPickFolder={onPickFolder}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "添加文件或文件夹" }));
  await expect.element(page.getByRole("menuitem", { name: "文件…" })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: "文件夹…" }));
  expect(onPickFolder).toHaveBeenCalledOnce();
});
