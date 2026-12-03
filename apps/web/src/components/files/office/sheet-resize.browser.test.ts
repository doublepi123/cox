import JSZip from "jszip";
import { createElement } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../../test/render";
import Spreadsheet from "./Spreadsheet";
import "~/index.css";
import type { SheetMethods } from "./sheet-protocol";
import { createWorkerClient } from "./worker-rpc";

it.each([false, true])(
  "draws text from cells scrolled out before the frame, frozen: %s",
  async (frozen) => {
    const archive = new JSZip();
    archive.file(
      "xl/workbook.xml",
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sample" sheetId="1" r:id="sheet"/></sheets></workbook>',
    );
    archive.file(
      "xl/_rels/workbook.xml.rels",
      '<Relationships><Relationship Id="sheet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    );
    archive.file(
      "xl/styles.xml",
      '<styleSheet><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="2"><xf/><xf applyAlignment="1"><alignment vertical="center"/></xf></cellXfs></styleSheet>',
    );
    archive.file(
      "xl/worksheets/sheet1.xml",
      `<worksheet>${frozen ? '<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" state="frozen" topLeftCell="B2"/></sheetView></sheetViews>' : ""}<sheetData><row r="2"><c r="B2" t="inlineStr"><is><t>${"M".repeat(60)}</t></is></c></row><row r="4"><c r="C4" t="inlineStr" s="1"><is><t>MMMM</t></is></c></row></sheetData><mergeCells><mergeCell ref="C4:C40"/></mergeCells></worksheet>`,
    );
    const bytes = await archive.generateAsync({ type: "arraybuffer" });
    const client = createWorkerClient<SheetMethods>(
      new Worker(new URL("./spreadsheet.worker.ts", import.meta.url), { type: "module" }),
    );
    const inked = async (
      at: { x: number; y: number },
      area: { x: number; y: number; width: number; height: number },
    ) => {
      const frame = await client.call("frame", {
        sheet: 0,
        ...at,
        width: 400,
        height: 300,
        ratio: 1,
        offset: { x: 0, y: 0 },
        wider: undefined,
      });
      const canvas = new OffscreenCanvas(frame!.bitmap.width, frame!.bitmap.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(frame!.bitmap, 0, 0);
      frame!.bitmap.close();
      const pixels = context.getImageData(area.x, area.y, area.width, area.height).data;
      return pixels.some(
        (value, index) => index % 4 === 0 && value < 128 && pixels[index + 3]! > 0,
      );
    };
    try {
      await client.call("open", {
        bytes,
      });
      // B2's text overflows to the right well past B, and the merge centres C4's text far below row 4.
      const panes = frozen ? { x: 64, y: 20 } : { x: 0, y: 0 };
      expect(
        await inked({ x: 160, y: 0 }, { x: panes.x + 40, y: 20, width: 200, height: 20 }),
      ).toBe(true);
      expect(await inked({ x: 0, y: 200 }, { x: 128, y: 200, width: 64, height: 80 })).toBe(true);
    } finally {
      client.close();
    }
  },
);

it("Shift+Click on a hyperlinked cell does not follow the link", async () => {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>',
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Example</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks></worksheet>',
  );
  archive.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>',
  );
  const bytes = await archive.generateAsync({ type: "arraybuffer" });
  const container = document.createElement("div");
  Object.assign(container.style, { display: "flex", width: "500px", height: "300px" });
  await using screen = await render(
    createElement(Spreadsheet, {
      bytes,
      onDetails: vi.fn(),
      onError: vi.fn(),
    }),
    { container },
  );
  const summary = screen.getByRole("grid", { name: "Summary" });
  await expect.element(summary).toBeVisible();
  const root = summary.element();
  const canvas = root.querySelector("canvas")!;
  await vi.waitFor(() => {
    const pixel = canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data;
    expect(pixel[3]).toBeGreaterThan(0);
    expect(Array.from(pixel.slice(0, 3))).not.toEqual([255, 255, 255]);
  });
  // Synthetic pointer events have no browser pointer to capture.
  using _capture = vi.spyOn(root, "setPointerCapture").mockImplementation(() => {});
  using _release = vi.spyOn(root, "releasePointerCapture").mockImplementation(() => {});
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  const rect = canvas.getBoundingClientRect();
  const clickLink = (shiftKey: boolean) =>
    act(() => {
      const init = {
        bubbles: true,
        pointerId: 1,
        button: 0,
        clientX: rect.left + 76,
        clientY: rect.top + 30,
        shiftKey,
      };
      root.dispatchEvent(new PointerEvent("pointerdown", init));
      root.dispatchEvent(new PointerEvent("pointerup", init));
    });

  await clickLink(true);
  expect(open).not.toHaveBeenCalled();

  await clickLink(false);
  expect(open).toHaveBeenCalledWith("https://example.com/", "_blank", "noopener,noreferrer");
});

it("keeps the selected cell in view after an earlier keyboard jump finishes", async () => {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sample" sheetId="1" r:id="sheet"/></sheets></workbook>',
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="sheet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row><row r="1000"><c r="A1000"><v>99</v></c></row></sheetData></worksheet>',
  );
  const container = document.createElement("div");
  Object.assign(container.style, { display: "flex", width: "500px", height: "300px" });
  await using screen = await render(
    createElement(Spreadsheet, {
      bytes: await archive.generateAsync({ type: "arraybuffer" }),
      onDetails: vi.fn(),
      onError: vi.fn(),
    }),
    { container },
  );
  const grid = screen.getByRole("grid", { name: "Sample" });
  await expect.element(grid).toBeVisible();
  const root = grid.element();
  const canvas = root.querySelector("canvas")!;
  await vi.waitFor(() => {
    const red = canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0];
    expect(red).toBeGreaterThan(0);
    expect(red).toBeLessThan(255);
  });
  const postMessage = Worker.prototype.postMessage;
  let finishJump: (() => Promise<void>) | undefined;
  let jump: { ok: boolean; value?: { start: { y: number } } } | undefined;
  using _hold = vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
    this: Worker,
    message: { method: string; id: number },
    options?: Transferable[] | StructuredSerializeOptions,
  ) {
    if (message.method !== "position") {
      Reflect.apply(postMessage, this, [message, options]);
      return;
    }
    finishJump = () =>
      new Promise<void>((resolve) => {
        const receive = (
          event: MessageEvent<{ id: number; ok: boolean; value?: { start: { y: number } } }>,
        ) => {
          if (event.data.id !== message.id) return;
          this.removeEventListener("message", receive);
          jump = event.data;
          resolve();
        };
        this.addEventListener("message", receive);
        Reflect.apply(postMessage, this, [message, options]);
      });
  });

  root.focus();
  await userEvent.keyboard("{Control>}{ArrowDown}{/Control}");
  await expect.element(grid).toHaveAttribute("aria-activedescendant", "office-cell-999-0");
  using _capture = vi.spyOn(root, "setPointerCapture").mockImplementation(() => {});
  const rect = canvas.getBoundingClientRect();
  const pointer = {
    bubbles: true,
    pointerId: 1,
    button: 0,
    clientX: rect.left + 60,
    clientY: rect.top + 30,
  };
  await act(() => {
    root.dispatchEvent(new PointerEvent("pointerdown", pointer));
    root.dispatchEvent(new PointerEvent("pointerup", pointer));
  });
  await expect.element(grid).toHaveAttribute("aria-activedescendant", "office-cell-0-0");
  if (!finishJump) throw new Error("Missing cell position request");
  await act(finishJump);
  expect(jump?.ok).toBe(true);
  expect(jump?.value?.start.y).toBeGreaterThan(root.clientHeight);
  expect(root.scrollTop).toBe(0);
});
