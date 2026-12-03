import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";

it("keeps the row-layout editor open after moving an item to another line", async () => {
  const previousLayout = getClientSettings().sidebarRowLayout;
  await using _cleanup = {
    [Symbol.asyncDispose]: () => updateClientSettings({ sidebarRowLayout: previousLayout }),
  };
  await using screen = await render(<SidebarRowLayoutRow />);
  await userEvent.click(screen.getByRole("button", { name: "Customize" }));
  const dialog = page.getByRole("dialog", { name: "Sidebar thread rows" });
  await expect.element(dialog).toBeVisible();
  const item = Array.from(dialog.element().querySelectorAll<HTMLElement>("[draggable=true]")).find(
    (candidate) => candidate.textContent?.includes("Project name"),
  );
  const target = dialog.getByRole("heading", { name: "Hidden items" }).element().closest("section");
  if (!item || !target) throw new Error("Expected a draggable item and the hidden lane");
  const dataTransfer = new DataTransfer();
  await act(() => {
    item.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }),
    );
  });
  await act(() => {
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  await expect
    .poll(() =>
      Array.from(
        target.querySelectorAll("[draggable=true]"),
        (row) => row.firstElementChild?.textContent,
      ),
    )
    .toContain("Project name");
  await expect.element(dialog).toBeVisible();
});

it("announces an Escape-cancelled layout drag and keeps the dialog open", async () => {
  await page.viewport(1280, 900);
  await using screen = await render(<SidebarRowLayoutRow />);
  await userEvent.click(screen.getByRole("button", { name: "Customize" }));
  const dialog = page.getByRole("dialog", { name: "Sidebar thread rows" });
  await expect.element(dialog).toBeVisible();

  const item = Array.from(dialog.element().querySelectorAll<HTMLElement>("[draggable=true]")).find(
    (candidate) => candidate.textContent?.includes("Project name"),
  );
  if (item === undefined) throw new Error("Could not find the project name layout item");
  const before = Array.from(item.parentElement!.querySelectorAll<HTMLElement>("[draggable=true]"));
  const dataTransfer = new DataTransfer();
  const pointer = (type: string, clientX: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX,
    });
  await act(() => item.dispatchEvent(pointer("pointerdown", 10)));
  await act(() => item.dispatchEvent(pointer("pointermove", 30)));
  await act(() => {
    item.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }),
    );
  });
  await userEvent.keyboard("{Escape}");

  await expect.element(dialog.getByRole("status")).toHaveTextContent("Put Project name back.");
  await expect.element(dialog).toBeVisible();
  expect(Array.from(item.parentElement!.querySelectorAll<HTMLElement>("[draggable=true]"))).toEqual(
    before,
  );
});
