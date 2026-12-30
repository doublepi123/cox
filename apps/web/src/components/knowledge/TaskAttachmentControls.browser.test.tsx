import type { TaskAttachment } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { translateCurrent as t } from "~/i18n";
import { act, render } from "../../../test/render";
import {
  TaskAttachmentList,
  TaskAttachmentPicker,
  useTaskFileDrop,
} from "./TaskAttachmentControls";

const report: TaskAttachment = {
  id: "report",
  type: "file",
  name: "release-notes-and-revision-history.html",
  mimeType: "text/html",
  sizeBytes: 1024,
};

it("accepts multi-file selections and routes phone menu items to the matching native input", async () => {
  const { innerWidth, innerHeight } = window;
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  await page.viewport(960, 600);
  const add = vi.fn<(files: File[]) => void>();
  const remove = vi.fn();
  const canvas = document.createElement("canvas");
  canvas.getContext("2d")!.fillRect(0, 0, canvas.width / 2, canvas.height);
  const image = new File(
    [await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)))],
    "photo.png",
    { type: "image/png" },
  );
  await using screen = await render(
    <div className="grid gap-2 p-2">
      <TaskAttachmentList items={[image, report]} remove={remove} load={vi.fn()} />
      <TaskAttachmentPicker add={add} disabled={false} />
    </div>,
  );
  const attach = screen.getByRole("button", { name: t("Attach files") });
  const input = screen.container.querySelector<HTMLInputElement>("input[type=file]")!;
  using click = vi.spyOn(input, "click").mockImplementation(() => {});
  await attach.click();
  expect(click).toHaveBeenCalledOnce();
  await userEvent.upload(input, [image, new File(["sample"], "plan.txt")]);
  expect(add.mock.calls[0]?.[0].map((file) => file.name)).toEqual([image.name, "plan.txt"]);
  expect(input.value).toBe("");
  await page.viewport(320, 640);
  await attach.click();
  const camera = screen.container.querySelector<HTMLInputElement>('input[capture="environment"]')!;
  const media = screen.container.querySelector<HTMLInputElement>(
    'input[accept="image/*,video/*"]',
  )!;
  expect(media.multiple).toBe(true);
  expect(camera.multiple).toBe(false);
  using take = vi.spyOn(camera, "click").mockImplementation(() => {});
  const takePhoto = page.getByRole("menuitem", { name: t("Take photo…") });
  await expect.element(takePhoto).toBeVisible();
  await takePhoto.click();
  expect(take).toHaveBeenCalledOnce();
  expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth);
  await screen.getByRole("button", { name: t("Remove {name}", { name: image.name }) }).click();
  expect(remove).toHaveBeenCalledWith(image);
});

function DropInput({ add, disabled }: { add: (files: File[]) => void; disabled: boolean }) {
  const { dropProps, dragging } = useTaskFileDrop(add, disabled);
  return (
    <div {...dropProps}>
      <textarea data-dragging={dragging} />
    </div>
  );
}

it("consumes file drops and pastes without taking over text paste or sorting gestures", async () => {
  const add = vi.fn();
  await using screen = await render(<DropInput add={add} disabled={false} />);
  const input = screen.getByRole("textbox").element();
  const dataTransfer = new DataTransfer();
  const options = { bubbles: true, cancelable: true, dataTransfer, clipboardData: dataTransfer };
  dataTransfer.setData("text/plain", "draft");
  expect(input.dispatchEvent(new ClipboardEvent("paste", options))).toBe(true);
  expect(input.dispatchEvent(new DragEvent("dragover", options))).toBe(true);
  expect(input.dispatchEvent(new DragEvent("drop", options))).toBe(true);
  const file = new File(["example"], "report.txt");
  dataTransfer.items.add(file);
  await act(() => expect(input.dispatchEvent(new DragEvent("dragover", options))).toBe(false));
  expect(input.getAttribute("data-dragging")).toBe("true");
  await act(() => expect(input.dispatchEvent(new DragEvent("drop", options))).toBe(false));
  expect(input.getAttribute("data-dragging")).toBe("false");
  expect(input.dispatchEvent(new ClipboardEvent("paste", options))).toBe(false);
  expect(add.mock.calls).toEqual([[[file]], [[file]]]);
  await screen.rerender(<DropInput add={add} disabled />);
  expect(input.dispatchEvent(new DragEvent("drop", options))).toBe(false);
  expect(add).toHaveBeenCalledTimes(2);
});

it("loads saved files on demand, displays HTML only as source and downloads by name", async () => {
  const load = vi.fn(async () => new Blob(['<b id="attachment-element">sample</b>']));
  await using screen = await render(<TaskAttachmentList items={[report]} load={load} />);
  expect(load).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: t("Remove {name}", { name: report.name }) }).elements(),
  ).toHaveLength(0);
  await screen.getByRole("button", { name: t("Preview {name}", { name: report.name }) }).click();
  const dialog = page.getByRole("dialog", { name: report.name });
  await expect.element(dialog.getByText(/attachment-element/)).toBeVisible();
  expect(dialog.element().querySelector("iframe, #attachment-element")).toBeNull();
  expect(dialog.getByRole("button", { name: t("Show rendered page") }).elements()).toHaveLength(0);
  expect(load).toHaveBeenCalledWith(report);
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  const downloads: string[] = [];
  using _click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  await screen.getByRole("button", { name: t("Download {name}", { name: report.name }) }).click();
  expect(downloads).toEqual([report.name]);
});

it("ignores a saved image that finishes loading after the list changes", async () => {
  const request = Promise.withResolvers<Blob>();
  const load = vi.fn(() => request.promise);
  const image: TaskAttachment = {
    id: "img",
    type: "image",
    name: "image.png",
    mimeType: "image/png",
    sizeBytes: 512,
  };
  await using screen = await render(<TaskAttachmentList items={[image]} load={load} />);
  expect(load).toHaveBeenCalledWith(image);
  await screen.rerender(<TaskAttachmentList items={[report]} load={load} />);
  await act(async () => {
    request.resolve(new Blob());
    await request.promise;
  });
  expect(load).toHaveBeenCalledOnce();
  expect(screen.container.querySelector("img")).toBeNull();
  expect(
    screen.getByRole("button", { name: t("Preview {name}", { name: report.name }) }).element(),
  ).toBeVisible();
});
