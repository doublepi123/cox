import JSZip from "jszip";
import { createElement } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../../test/render";
import { RightPanelSheet } from "../../RightPanelSheet";
import Spreadsheet from "./Spreadsheet";
import "~/index.css";
import { paintHeaders, paintSelection, shiftGrid } from "./sheet-paint";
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

it("only a plain click or Enter inside the cells follows a hyperlink", async () => {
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
    '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Example</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1:Z60" r:id="rId1"/></hyperlinks></worksheet>',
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
  const click = (clientX: number, clientY: number, shiftKey = false) =>
    act(() => {
      const init = { bubbles: true, pointerId: 1, button: 0, clientX, clientY, shiftKey };
      root.dispatchEvent(new PointerEvent("pointerdown", init));
      root.dispatchEvent(new PointerEvent("pointerup", init));
    });

  await click(rect.left + 76, rect.top + 30, true);
  expect(open).not.toHaveBeenCalled();

  await click(rect.left + 76, rect.top + 30);
  expect(open).toHaveBeenCalledWith("https://example.com/", "_blank", "noopener,noreferrer");

  await click(rect.left + root.clientWidth + 3, rect.top + 30);
  await click(rect.left + 76, rect.top + root.clientHeight + 3);
  expect(open).toHaveBeenCalledTimes(1);

  root.focus();
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(open).toHaveBeenCalledTimes(1);
  await userEvent.keyboard("{Enter}");
  expect(open).toHaveBeenCalledTimes(2);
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

it("Escape cancels a column resize without closing the panel sheet", async () => {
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
    '<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>',
  );
  const bytes = await archive.generateAsync({ type: "arraybuffer" });
  const onCloseSheet = vi.fn();
  await using _screen = await render(
    createElement(RightPanelSheet, {
      animationDurationMs: 0,
      open: true,
      onClose: onCloseSheet,
      children: createElement(
        "div",
        { style: { display: "flex", width: "300px", height: "300px" } },
        createElement(Spreadsheet, {
          bytes,
          onDetails: vi.fn(),
          onError: vi.fn(),
        }),
      ),
    }),
  );
  const grid = page.getByRole("grid", { name: "Sample" });
  await expect.element(grid).toBeVisible();
  const root = grid.element();
  const canvas = root.querySelector("canvas")!;
  await vi.waitFor(() => {
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeGreaterThan(0);
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeLessThan(255);
  });
  // Synthetic pointer events have no browser pointer to capture.
  using _capture = vi.spyOn(root, "setPointerCapture").mockImplementation(() => {});
  using release = vi.spyOn(root, "releasePointerCapture").mockImplementation(() => {});
  const rect = canvas.getBoundingClientRect();
  const pointer = { bubbles: true, pointerId: 1, button: 0, clientY: rect.top + 10 };
  await act(() => {
    root.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: rect.left + 108 }));
    root.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: rect.left + 148 }));
  });
  await userEvent.keyboard("{Escape}");
  expect(onCloseSheet).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledWith(1);
  // Holding Escape repeats the keydown, which must not also close the sheet.
  await act(() => {
    root.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", repeat: true, bubbles: true }),
    );
  });
  expect(onCloseSheet).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(onCloseSheet).toHaveBeenCalledOnce());
});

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
  // A1 holds no text: a frame with text waits on fetching its font, which can outlast `vi.waitFor`.
  archive.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1"/></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks></worksheet>',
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
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeGreaterThan(0);
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeLessThan(255);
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

it("leaves modified arrow keys on sheet tabs to the browser", async () => {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Details" sheetId="2" r:id="rId2"/></sheets></workbook>',
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
  );
  for (const sheet of [1, 2])
    archive.file(
      `xl/worksheets/sheet${sheet}.xml`,
      '<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>',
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
  const summaryTab = screen.getByRole("tab", { name: "Summary" });
  const detailsTab = screen.getByRole("tab", { name: "Details" });
  await expect.element(summaryTab).toHaveAttribute("aria-selected", "true");
  await userEvent.click(summaryTab);
  await expect.element(summaryTab).toHaveFocus();

  const observed: boolean[] = [];
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowRight") observed.push(event.defaultPrevented);
  };
  container.addEventListener("keydown", onKeyDown);
  for (const modifier of ["Alt", "Control", "Meta", "Shift"])
    await userEvent.keyboard(`{${modifier}>}{ArrowRight}{/${modifier}}`);
  container.removeEventListener("keydown", onKeyDown);
  expect(observed).toEqual([false, false, false, false]);

  await expect.element(summaryTab).toHaveFocus();
  await expect.element(summaryTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("grid", { name: "Summary" })).toBeVisible();

  await userEvent.keyboard("{ArrowRight}");
  await expect.element(detailsTab).toHaveFocus();
  await expect.element(detailsTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("grid", { name: "Details" })).toBeVisible();
});

it("does not paint a selection border when a selected cell scrolls behind a frozen pane", () => {
  const baseGrid = {
    startRow: 0,
    startCol: 0,
    rowOffsets: [0, 20, 40, 60, 80, 100],
    colOffsets: [0, 64, 128, 192],
  };
  const headers = { width: 32, height: 20 };
  const paint = (
    frozen: { rows: number; cols: number },
    panes: { width: number; height: number },
    shift: { x: number; y: number },
    range: { top: number; bottom: number; left: number; right: number },
  ) => {
    const canvas = document.createElement("canvas");
    canvas.width = 240;
    canvas.height = 140;
    const context = canvas.getContext("2d")!;
    paintSelection(context, {
      grid: shiftGrid(baseGrid, frozen, panes, shift),
      ratio: 1,
      headers,
      width: 208,
      height: 120,
      range,
      active: range,
    });
    return context;
  };
  const pixel = (context: CanvasRenderingContext2D, x: number, y: number) =>
    Array.from(context.getImageData(x, y, 1, 1).data);

  const behindFrozenRow = paint(
    { rows: 1, cols: 0 },
    { width: 0, height: 20 },
    { x: 0, y: -40 },
    { top: 1, bottom: 1, left: 0, right: 0 },
  );
  expect(pixel(behindFrozenRow, headers.width + 16, headers.height + 20)).toEqual([0, 0, 0, 0]);

  const behindFrozenCol = paint(
    { rows: 0, cols: 1 },
    { width: 64, height: 0 },
    { x: -80, y: 0 },
    { top: 0, bottom: 0, left: 1, right: 1 },
  );
  expect(pixel(behindFrozenCol, headers.width + 64, headers.height + 10)).toEqual([0, 0, 0, 0]);
});

it("clips scrolled header dividers out of the select-all corner", () => {
  const baseGrid = {
    startRow: 0,
    startCol: 0,
    rowOffsets: [0, 20, 40, 60, 80, 100],
    colOffsets: [0, 64, 128, 192],
  };
  const headers = { width: 44, height: 20 };
  const ratio = 2;
  const canvas = document.createElement("canvas");
  canvas.width = 240 * ratio;
  canvas.height = 140 * ratio;
  const context = canvas.getContext("2d")!;
  paintHeaders(context, {
    grid: shiftGrid(baseGrid, { rows: 0, cols: 0 }, { width: 0, height: 0 }, { x: -80, y: -25 }),
    ratio,
    headers,
    width: 240,
    height: 140,
    selected: undefined,
  });
  const pixel = (x: number, y: number) =>
    Array.from(context.getImageData(x * ratio, y * ratio, 1, 1).data);

  expect(pixel(28, 5)).toEqual([245, 245, 245, 255]);
  expect(pixel(5, 15)).toEqual([245, 245, 245, 255]);
  expect(pixel(92, 5)).toEqual([212, 212, 212, 255]);
  expect(pixel(5, 35)).toEqual([212, 212, 212, 255]);
  expect(pixel(headers.width, 5)).toEqual([189, 189, 189, 255]);
  expect(pixel(5, headers.height)).toEqual([189, 189, 189, 255]);
});

it("copies the selected cell with Ctrl+C on a non-Latin layout", async () => {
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
    '<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>',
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
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const init = { bubbles: true, cancelable: true, code: "KeyC", ctrlKey: true };
  await vi.waitFor(() =>
    expect(root.dispatchEvent(new KeyboardEvent("keydown", { ...init, key: "с" }))).toBe(false),
  );
  expect(root.dispatchEvent(new KeyboardEvent("keydown", { ...init, key: "j" }))).toBe(true);
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith("42"));
});
