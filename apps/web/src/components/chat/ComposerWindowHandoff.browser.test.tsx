import { expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { ComposerWindowHandoff } from "./ComposerWindowHandoff";

function fixture() {
  const canvas = document.createElement("canvas");
  canvas.width = 24;
  canvas.height = 12;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "red";
  ctx.fillRect(0, 0, 12, 12);
  ctx.fillStyle = "blue";
  ctx.fillRect(12, 0, 12, 12);
  return {
    listComputerHandoffWindows: vi.fn(async () => [{ id: "window:one", title: "Test window" }]),
    previewComputerHandoffWindow: vi.fn(async () => ({
      dataUrl: canvas.toDataURL("image/png"),
      width: canvas.width,
      height: canvas.height,
    })),
  };
}

it("keeps a selected native preview private until the user attaches it to the draft", async () => {
  const bridge = fixture();
  const onAttach = vi.fn(async (_file: File) => true);
  const onClose = vi.fn();
  await using screen = await render(<ComposerWindowHandoff {...{ bridge, onAttach, onClose }} />);
  await screen.getByRole("combobox").selectOptions("window:one");
  expect(bridge.previewComputerHandoffWindow).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Preview selected window" }).click();
  await expect.element(screen.getByRole("img", { name: "Private window preview" })).toBeVisible();
  expect(bridge.previewComputerHandoffWindow).toHaveBeenCalledExactlyOnceWith("window:one");
  expect(onAttach).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Attach screenshot to draft" }).click();
  await expect.poll(() => onAttach.mock.calls.length).toBe(1);
  const file = onAttach.mock.calls[0]![0];
  expect(file).toMatchObject({ name: "window-screenshot.png", type: "image/png" });
  const decoded = await createImageBitmap(file);
  expect(decoded).toMatchObject({ width: 24, height: 12 });
  decoded.close();
});

it("lets the user cancel a preview with no attachment or send", async () => {
  const bridge = fixture();
  const onAttach = vi.fn(async (_file: File) => true);
  const onClose = vi.fn();
  await using screen = await render(<ComposerWindowHandoff {...{ bridge, onAttach, onClose }} />);
  await screen.getByRole("combobox").selectOptions("window:one");
  await screen.getByRole("button", { name: "Preview selected window" }).click();
  await expect.element(screen.getByRole("img", { name: "Private window preview" })).toBeVisible();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(onAttach).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

it("attaches only the deliberately chosen region, excluding the rest of the preview", async () => {
  const bridge = fixture();
  const onAttach = vi.fn(async (_file: File) => true);
  const onClose = vi.fn();
  await using screen = await render(<ComposerWindowHandoff {...{ bridge, onAttach, onClose }} />);
  await screen.getByRole("combobox").selectOptions("window:one");
  await screen.getByRole("button", { name: "Preview selected window" }).click();
  await screen.getByRole("checkbox", { name: "Attach only a selected region" }).click();
  const attach = screen.getByRole("button", { name: "Attach screenshot to draft" });
  await expect.element(attach).toBeDisabled();
  await screen.getByRole("button", { name: "Choose center region" }).click();
  expect(onAttach).not.toHaveBeenCalled();
  await attach.click();
  await expect.poll(() => onAttach.mock.calls.length).toBe(1);
  const file = onAttach.mock.calls[0]![0];
  expect(file.name).toBe("window-region.png");
  const decoded = await createImageBitmap(file);
  expect(decoded).toMatchObject({ width: 12, height: 6 });
  decoded.close();
});
