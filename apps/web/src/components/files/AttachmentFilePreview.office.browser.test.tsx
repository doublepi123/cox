import "~/index.css";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { AttachmentFilePreview } from "./AttachmentFilePreview";
import JSZip from "jszip";
import { OFFICE_PREVIEW_MAX_COLUMNS, type OfficeWorkerResult } from "./officePreviewProtocol";

it.each(["<w:body/>", "<w:body></w:body>"])(
  "opens an empty Word document with %s",
  async (body) => {
    const { default: JSZip } = await import("jszip");
    const { prepareOffice } = await import("./officeArchive");
    const archive = new JSZip().file(
      "word/document.xml",
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${body}</w:document>`,
    );
    const prepared = await prepareOffice(
      await archive.generateAsync({ type: "arraybuffer" }),
      "docx",
    );
    const result = await JSZip.loadAsync(prepared.bytes);
    const xml = new DOMParser().parseFromString(
      await result.file("word/document.xml")!.async("string"),
      "application/xml",
    );
    expect(xml.querySelector("parsererror")).toBeNull();
    expect(
      xml.getElementsByTagNameNS(
        "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        "body",
      ),
    ).toHaveLength(1);
  },
);

it.each([false, true])(
  "rejects excessive archive entries before JSZip (directories: %s)",
  async (directories) => {
    const { default: JSZip } = await import("jszip");
    const { prepareOffice } = await import("./officeArchive");
    const archive = new JSZip();
    for (let i = 0; i < 4096; i++)
      archive.file(`entry-${i}${directories ? "/" : ".txt"}`, "", { dir: directories });
    const bytes = await archive.generateAsync({ type: "arraybuffer" });
    const load = vi.spyOn(JSZip, "loadAsync");
    try {
      await expect(prepareOffice(bytes, "docx")).rejects.toThrow("2,048 entries");
      expect(load).not.toHaveBeenCalled();
      // The actual central-directory records must also be bounded if EOCD lies.
      const view = new DataView(bytes);
      view.setUint16(bytes.byteLength - 22 + 8, 1, true);
      view.setUint16(bytes.byteLength - 22 + 10, 1, true);
      await expect(prepareOffice(bytes, "docx")).rejects.toThrow("2,048 entries");
      expect(load).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
    }
  },
);

it("rejects oversized embedded images before decoding pixels and retains ordinary images", async () => {
  const { officeImageBitmap } = await import("./office/image-bitmap");
  const canvas = new OffscreenCanvas(2, 3);
  canvas.getContext("2d");
  const blob = await canvas.convertToBlob({ type: "image/png" });
  const bytes = await blob.arrayBuffer();
  new DataView(bytes).setUint32(16, 12000);
  new DataView(bytes).setUint32(20, 12000);
  const decode = vi.spyOn(globalThis, "createImageBitmap");
  try {
    await expect(officeImageBitmap(new Blob([bytes]))).rejects.toThrow("pixel limit");
    expect(decode).not.toHaveBeenCalled();
    const bitmap = await officeImageBitmap(blob);
    expect([bitmap.width, bitmap.height]).toEqual([2, 3]);
    bitmap.close();
  } finally {
    decode.mockRestore();
  }
});

it("decodes embedded JPEGs whose metadata pushes the frame header past the first 256 KiB", async () => {
  const { officeImageBitmap } = await import("./office/image-bitmap");
  const canvas = new OffscreenCanvas(120, 80);
  canvas.getContext("2d");
  const jpeg = new Uint8Array(
    await (await canvas.convertToBlob({ type: "image/jpeg" })).arrayBuffer(),
  );
  const comment = new Uint8Array(60_004).fill(0x20);
  new DataView(comment.buffer).setUint16(0, 0xfffe);
  new DataView(comment.buffer).setUint16(2, comment.length - 2);
  const blob = new Blob([jpeg.subarray(0, 2), ...Array(5).fill(comment), jpeg.subarray(2)], {
    type: "image/jpeg",
  });
  const bitmap = await officeImageBitmap(blob).catch(() => undefined);
  expect([bitmap?.width, bitmap?.height]).toEqual([120, 80]);
  bitmap?.close();
});

it.each(["utf-16le", "utf-16be", "windows-1252"])(
  "preserves %s Office XML and safe hyperlink targets",
  async (encoding) => {
    const { default: JSZip } = await import("jszip");
    const { prepareOffice } = await import("./officeArchive");
    const archive = new JSZip();
    const encode = (text: string) => {
      const xml = `<?xml version="1.0" encoding="${encoding}"?>${text}`;
      if (encoding === "windows-1252") return Uint8Array.from(xml, (char) => char.charCodeAt(0));
      const bytes = new Uint8Array(2 + xml.length * 2);
      const view = new DataView(bytes.buffer);
      const little = encoding === "utf-16le";
      view.setUint16(0, 0xfeff, little);
      for (let i = 0; i < xml.length; i++) view.setUint16(2 + i * 2, xml.charCodeAt(i), little);
      return bytes;
    };
    archive.file(
      "word/document.xml",
      encode(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>café</w:t></w:r></w:p></w:body></w:document>',
      ),
    );
    archive.file(
      "word/_rels/document.xml.rels",
      encode(
        `<Relationships>${["https://example.com/page", "http://example.com", "mailto:maria@example.com", "javascript:alert(1)", "file:///tmp/private"].map((target, i) => `<Relationship Id="r${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${target}"/>`).join("")}</Relationships>`,
      ),
    );
    const prepared = await prepareOffice(
      await archive.generateAsync({ type: "arraybuffer" }),
      "docx",
    );
    const result = await JSZip.loadAsync(prepared.bytes);
    expect(await result.file("word/document.xml")!.async("string")).toContain("café");
    const links = await result.file("word/_rels/document.xml.rels")!.async("string");
    expect(links).toContain('encoding="UTF-8"');
    expect(links).toContain("https://example.com/page");
    expect(links).toContain("http://example.com");
    expect(links).toContain("mailto:maria@example.com");
    expect(links).not.toContain("javascript:");
    expect(links).not.toContain("file:");
  },
);

it.each([
  ["", "worksheets/./sheet1.xml", false, false],
  ["x:", "../xl/worksheets/sheet1.xml", false, false],
  ["", "/xl/worksheets/sheet1.xml", true, false],
  ["", "worksheets/sheet1.xml", false, true],
  ["", "worksheets/sheet1.xml", true, true],
])(
  "preserves %sworksheet metadata with relationship target %s",
  async (prefix, target, empty, localPrefix) => {
    const { default: JSZip } = await import("jszip");
    const archive = new JSZip();
    const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    archive.file(
      "xl/workbook.xml",
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Chart" sheetId="2" r:id="c"/><sheet name="Sheet" sheetId="1" r:id="s"/></sheets></workbook>',
    );
    archive.file(
      "xl/_rels/workbook.xml.rels",
      `<Relationships><Relationship Id="s" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${target}"/><Relationship Id="c" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>`,
    );
    archive.file(
      "xl/worksheets/sheet1.xml",
      `<${prefix}worksheet xmlns${prefix ? ":x" : ""}="${ns}"><${prefix}dimension ref="XFD1048576"/><${prefix}sheetViews><${prefix}sheetView showGridLines="0"/></${prefix}sheetViews><${prefix}sheetFormatPr defaultColWidth="30"/><${prefix}cols><${prefix}col min="${OFFICE_PREVIEW_MAX_COLUMNS - 1}" max="${OFFICE_PREVIEW_MAX_COLUMNS + 10}" width="20"/><${prefix}col min="${OFFICE_PREVIEW_MAX_COLUMNS + 1}" max="${OFFICE_PREVIEW_MAX_COLUMNS + 30}" hidden="1"/></${prefix}cols><${prefix}sheetData><${prefix}row ht="42" customHeight="1" hidden="1"><${prefix}c r="A50" t="inlineStr"><${prefix}is><${prefix}t>${"value".repeat(1000)}</${prefix}t></${prefix}is></${prefix}c></${prefix}row></${prefix}sheetData><${prefix}mergeCells><${prefix}mergeCell ref="XFD1048576"/></${prefix}mergeCells></${prefix}worksheet>`
        .replace(
          /<((?:x:)?(?:col|dimension|mergeCell))\b([^>]*)\/>/g,
          prefix ? "<$1$2></$1>" : "$&",
        )
        .replace(/<sheetData>[\s\S]*?<\/sheetData>/, (data) => (empty ? "<sheetData/>" : data))
        .replace(/<(\/?)sheetData\b/g, (tag, closing: string) =>
          localPrefix ? `<${closing}x:sheetData${closing ? "" : ` xmlns:x="${ns}"`}` : tag,
        )
        .replace(/="([^"]*)"/g, (attribute, value: string) =>
          prefix || empty
            ? ` = '${value.replace(/\d/g, (digit) => `&#${digit.charCodeAt(0)};`)}'`
            : attribute,
        ),
    );
    const bytes = await archive.generateAsync({ type: "arraybuffer" });
    const worker = new Worker(new URL("./officePreview.worker.ts", import.meta.url), {
      type: "module",
    });
    try {
      const result = await new Promise<OfficeWorkerResult>((resolve) => {
        worker.addEventListener(
          "message",
          (event: MessageEvent<OfficeWorkerResult>) => resolve(event.data),
          { once: true },
        );
        worker.postMessage({ type: "open", kind: "xlsx", bytes }, [bytes]);
      });
      expect(result.type).toBe("xlsx");
      if (result.type !== "xlsx") throw new Error("Expected bounded workbook");
      const bounded = await JSZip.loadAsync(result.bytes);
      const sheet = new DOMParser().parseFromString(
        await bounded.file("xl/worksheets/sheet1.xml")!.async("string"),
        "application/xml",
      );
      expect(sheet.querySelector("parsererror")).toBeNull();
      const row = sheet.getElementsByTagNameNS(ns, "row")[0];
      if (empty) expect(row).toBeUndefined();
      else {
        expect(row!.getAttribute("ht")).toBe("42");
        expect(row!.getAttribute("hidden")).toBe("1");
        expect(row!.getElementsByTagNameNS(ns, "c")[0]!.getAttribute("r")).toBe("A50");
        expect(row!.getElementsByTagNameNS(ns, "t")[0]!.textContent).toHaveLength(4096);
      }
      expect(sheet.getElementsByTagNameNS(ns, "dimension")).toHaveLength(0);
      expect(sheet.getElementsByTagNameNS(ns, "mergeCell")).toHaveLength(0);
      const sheetView = sheet.getElementsByTagNameNS(ns, "sheetView")[0]!;
      expect(sheetView.getAttribute("showGridLines")).toBe("0");
      const sheetFormat = sheet.getElementsByTagNameNS(ns, "sheetFormatPr")[0]!;
      expect(sheetFormat.getAttribute("defaultColWidth")).toBe("30");
      const columns = [...sheet.getElementsByTagNameNS(ns, "col")].map((column) =>
        ["min", "max", "width"].map((name) => column.getAttribute(name)),
      );
      expect(columns).toEqual([
        [String(OFFICE_PREVIEW_MAX_COLUMNS - 1), String(OFFICE_PREVIEW_MAX_COLUMNS), "20"],
        // Hidden columns keep their span past the limit, so they stay hidden.
        [String(OFFICE_PREVIEW_MAX_COLUMNS + 1), String(OFFICE_PREVIEW_MAX_COLUMNS + 30), null],
      ]);
    } finally {
      worker.terminate();
    }
  },
);

it("reports the final slide at maximum scroll after page visibility changes", async () => {
  const { OfficePages } = await import("./office/OfficePages");
  const changed = vi.fn();
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:400px;height:400px";
  await using screen = await render(
    <OfficePages
      pages={Array.from({ length: 6 }, () => ({ width: 400, height: 240 }))}
      label="Slides"
      paint={async () => undefined}
      onPageChange={changed}
      onError={(error) => {
        throw error;
      }}
    />,
    { container },
  );
  const scroller = screen.container.querySelector<HTMLElement>("[data-office-pages]")!;
  await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight));
  await act(() => {
    scroller.scrollTop = scroller.scrollHeight;
  });
  await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(5));
  await act(() => {
    scroller.scrollTop = 10;
  });
  await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(0));
});

it("does not overwrite the selected slide when a programmatic jump clamps at maximum scroll", async () => {
  const { OfficePages } = await import("./office/OfficePages");
  const scroll = createRef<(index: number, y?: number) => void>();
  const changed = vi.fn();
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:400px;height:500px";
  await using screen = await render(
    <OfficePages
      pages={Array.from({ length: 6 }, () => ({ width: 400, height: 240 }))}
      label="Slide"
      paint={async () => undefined}
      scrollRef={scroll}
      onPageChange={changed}
      onError={(error) => {
        throw error;
      }}
    />,
    { container },
  );
  const scroller = screen.container.querySelector<HTMLElement>("[data-office-pages]")!;
  await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight));

  const scrollToAndWait = async (index: number) => {
    const scrolled = new Promise<void>((resolve) =>
      scroller.addEventListener("scroll", () => resolve(), { once: true }),
    );
    await act(() => scroll.current?.(index));
    await act(async () => {
      await scrolled;
    });
  };

  await scrollToAndWait(3);
  expect(scroller.scrollTop + scroller.clientHeight).toBeLessThan(scroller.scrollHeight - 1);
  await scrollToAndWait(4);
  expect(scroller.scrollTop + scroller.clientHeight).toBeGreaterThanOrEqual(
    scroller.scrollHeight - 1,
  );
  expect(changed).not.toHaveBeenCalled();

  // Clamped jumps that do not move scrollTop emit no scroll event and must not swallow later user scrolls.
  await act(() => scroll.current?.(5));
  await act(() => scroll.current?.(4));
  await act(() => {
    scroller.scrollTop = 10;
  });
  await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(0));
  await act(() => {
    scroller.scrollTop = scroller.scrollHeight;
  });
  await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(5));
});

it("scrolls to a page requested before layout adds it once its row mounts", async () => {
  const { OfficePages } = await import("./office/OfficePages");
  const scroll = createRef<(index: number, y?: number) => void>();
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:400px;height:400px";
  const pages = (count: number) => (
    <OfficePages
      pages={Array.from({ length: count }, () => ({ width: 400, height: 240 }))}
      label="Page"
      paint={async () => undefined}
      scrollRef={scroll}
      onError={(error) => {
        throw error;
      }}
    />
  );
  await using screen = await render(pages(6), { container });
  const scroller = screen.container.querySelector<HTMLElement>("[data-office-pages]")!;
  await act(() => scroll.current?.(58));
  expect(scroller.scrollTop).toBe(0);
  await screen.rerender(pages(60));
  await vi.waitFor(() => {
    const row = screen.container.querySelector<HTMLElement>('[aria-label="Page 59"]');
    expect(row).not.toBeNull();
    expect(scroller.scrollTop).toBe(row!.offsetTop - 24);
  });
});

it.each([
  [
    new URL("../../../test/fixtures/file-passwords/locked.docx", import.meta.url),
    "docx",
    "Unlocked Word",
  ],
  [
    new URL("../../../test/fixtures/file-passwords/standard.docx", import.meta.url),
    "docx",
    "Unlocked Word",
  ],
  [
    new URL("../../../test/fixtures/file-passwords/locked.odt", import.meta.url),
    "odt",
    "Unlocked Writer",
  ],
  [
    new URL("../../../test/fixtures/file-passwords/locked.epub", import.meta.url),
    "epub",
    "Unlocked EPUB",
  ],
] as const)("opens the password-protected document at %s", async (src, kind, content) => {
  const blob = await fetch(src).then((response) => response.blob());
  const file = new File([blob], `locked.${kind}`, { type: "application/octet-stream" });
  await using screen = await render(
    <AttachmentFilePreview
      name={file.name}
      mimeType={file.type}
      file={file}
      sizeBytes={file.size}
    />,
  );
  const password = screen.getByLabelText("File password");
  await password.fill("wrong");
  await screen.getByRole("button", { name: "Unlock" }).click();
  await expect.element(screen.getByText("Incorrect password. Try again.")).toBeVisible();
  await expect.element(password).toHaveFocus();
  await password.fill("open me");
  await screen.getByRole("button", { name: "Unlock" }).click();
  if (kind === "docx") await expect.element(screen.getByText(content)).toBeVisible();
  else {
    await vi.waitFor(() => {
      const frame = screen.container.querySelector("iframe");
      expect(frame?.getAttribute("srcdoc")).toContain(content);
    });
  }
});
