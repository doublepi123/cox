import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import { prepareOffice } from "./officeArchive";
import { unlockOpenDocument } from "./openDocumentEncryption";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const V = 'xmlns:v="urn:schemas-microsoft-com:vml"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const relationship = (type: string, target: string) =>
  `<Relationship Id="${type}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const paragraph = (text: string, properties = "") =>
  `<w:p>${properties}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

async function wordFile(
  body: string,
  parts: Partial<Record<"styles" | "numbering" | "header" | "footer" | "footnotes", string>> = {},
  section = "",
  extraRels = "",
  media: Record<string, string> = {},
) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="svg" ContentType="image/svg+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship("officeDocument", "word/document.xml")}</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Object.keys(
      parts,
    )
      .map((part) => relationship(part, `${part}.xml`))
      .join("")}${extraRels}</Relationships>`,
  );
  for (const [part, xml] of Object.entries(parts)) zip.file(`word/${part}.xml`, xml);
  for (const [path, data] of Object.entries(media)) zip.file(path, data);
  zip.file(
    "word/document.xml",
    `<w:document ${W} ${V} ${R}><w:body>${body}<w:sectPr>${section}<w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

async function prepared(bytes: ArrayBuffer) {
  const result = await prepareOffice(bytes, "docx");
  const zip = await JSZip.loadAsync(result.bytes);
  return { truncated: result.truncated, part: (path: string) => zip.file(path)?.async("string") };
}

describe("Word preview relationships", () => {
  it("drops a malformed external hyperlink relationship while keeping body text", async () => {
    const result = await prepared(
      await wordFile(
        paragraph("Body text"),
        {},
        "",
        `<Relationship Id="badLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="http://[placeholder]/" TargetMode="External"/>`,
      ),
    );
    expect(result.truncated).toBe(false);
    expect(await result.part("word/document.xml")).toContain("Body text");
    expect(await result.part("word/_rels/document.xml.rels")).not.toContain("badLink");
  });

  it("keeps a document with an embedded SVG image", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
    const body = `${paragraph("Before")}<w:p><w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="image"/></w:drawing></w:r></w:p>`;
    const result = await prepared(
      await wordFile(body, {}, "", relationship("image", "media/image1.svg"), {
        "word/media/image1.svg": svg,
      }),
    );
    expect(result.truncated).toBe(false);
    expect(await result.part("word/document.xml")).toContain("Before");
    expect(await result.part("word/media/image1.svg")).toBe(svg);
  });

  it("keeps a VML picture whose imagedata carries a shape id before r:id", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
    const body = `<w:p><w:r><w:pict><v:shape><v:imagedata id="_x0000_i1025" r:id="image"/></v:shape></w:pict></w:r></w:p>`;
    const result = await prepared(
      await wordFile(body, {}, "", relationship("image", "media/image1.svg"), {
        "word/media/image1.svg": svg,
      }),
    );
    expect(await result.part("word/media/image1.svg")).toBe(svg);
  });
});

describe("Word relationship targets", () => {
  it.each([" https://", "\\\\my server\\share"])(
    "drops untrimmed or UNC hyperlink relationships without failing (%s)",
    async (target) => {
      const result = await prepared(
        await wordFile(
          paragraph("Body text"),
          {},
          "",
          `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}"/>`,
        ),
      );
      expect(result.truncated).toBe(false);
      expect(await result.part("word/document.xml")).toContain("Body text");
      expect(await result.part("word/_rels/document.xml.rels")).not.toContain("rId9");
    },
  );

  it("drops several relationships and keeps the ones between them", async () => {
    const hyperlink = (id: string, target: string) =>
      `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}" TargetMode="External"/>`;
    const result = await prepared(
      await wordFile(
        paragraph("Body text"),
        {},
        "",
        hyperlink("drop1", " https://") +
          hyperlink("keep", "https://example.com/") +
          hyperlink("drop2", "\\\\server\\share"),
      ),
    );
    expect(await result.part("word/_rels/document.xml.rels")).toBe(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${hyperlink("keep", "https://example.com/")}</Relationships>`,
    );
  });

  it.each([
    ["header 1.xml", "word/header 1.xml"],
    ["/word/header 1.xml", "word/header 1.xml"],
    ["%2E%2E/word/header 1.xml", "word/header 1.xml"],
  ])("keeps header references whose literal ZIP path matches %s", async (target, zipPath) => {
    const result = await prepared(
      await wordFile(
        paragraph("Body text"),
        {},
        '<w:headerReference w:type="default" r:id="hdr"/>',
        `<Relationship Id="hdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="${target}"/>`,
        { [zipPath]: `<w:hdr ${W}>${paragraph("Header text")}</w:hdr>` },
      ),
    );
    expect(result.truncated).toBe(false);
    expect(await result.part("word/document.xml")).toContain("<w:headerReference");
    expect(await result.part(zipPath)).toContain("Header text");
  });

  it("rejects %2e-encoded parent traversal aliasing word/document.xml", async () => {
    await expect(
      prepareOffice(
        await wordFile(
          paragraph("Body text"),
          {},
          "",
          `<Relationship Id="hdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="%2e%2e/word/document.xml"/>`,
        ),
        "docx",
      ),
    ).rejects.toThrow("Preview limited: this Word document has an aliased document part.");
  });
});

async function workbookFile(
  target: string,
  sheetPath: string,
  extraRels = "",
  targetMode = "Internal",
  sheetData = `<row r="1"><c r="A1"><v>42</v></c></row>`,
) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship("officeDocument", "xl/workbook.xml")}</Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ${R}><sheets><sheet name="Sample" sheetId="1" r:id="sheet"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="sheet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${target}" TargetMode="${targetMode}"/>${extraRels}</Relationships>`,
  );
  zip.file(
    sheetPath,
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetData}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

describe("Workbook relationship targets", () => {
  it.each(["sheet 1.xml", "sheet%201.xml", "sheet#1.xml"])(
    "prepares a worksheet whose ZIP name matches its target literally (%s)",
    async (name) => {
      const result = await prepareOffice(
        await workbookFile(`worksheets/${name}`, `xl/worksheets/${name}`),
        "xlsx",
      );
      const zip = await JSZip.loadAsync(result.bytes);
      expect(result.truncated).toBe(false);
      expect(await zip.file(`xl/worksheets/${name}`)?.async("string")).toContain("42");
    },
  );

  it("refuses a worksheet whose relationship is external", async () => {
    await expect(
      prepareOffice(
        await workbookFile("worksheets/sheet2.xml", "xl/worksheets/sheet2.xml", "", "External"),
        "xlsx",
      ),
    ).rejects.toThrow("invalid or too many sheets");
  });

  it("handles a malformed external relationship in workbook relationships", async () => {
    const result = await prepareOffice(
      await workbookFile(
        "worksheets/sheet1.xml",
        "xl/worksheets/sheet1.xml",
        `<Relationship Id="ext" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath" Target="http://[placeholder]/" TargetMode="External"/>`,
      ),
      "xlsx",
    );
    const zip = await JSZip.loadAsync(result.bytes);
    expect(result.truncated).toBe(false);
    expect(await zip.file("xl/worksheets/sheet1.xml")?.async("string")).toContain("42");
  });
});

describe("Workbook preview limits", () => {
  it("does not split a surrogate pair when truncating cell text", async () => {
    const prefix = "a".repeat(4095);
    const result = await prepareOffice(
      await workbookFile(
        "worksheets/sheet1.xml",
        "xl/worksheets/sheet1.xml",
        "",
        "Internal",
        `<row r="1"><c r="A1" t="inlineStr"><is><t>${prefix}🚀tail</t></is></c></row>`,
      ),
      "xlsx",
    );
    const zip = await JSZip.loadAsync(result.bytes);
    const sheet = await zip.file("xl/worksheets/sheet1.xml")?.async("string");
    expect(result.truncated).toBe(true);
    expect(sheet).toContain(`<t>${prefix}</t>`);
    expect(sheet).not.toContain("\ufffd");
  });
});

describe("Case-insensitive XML size limits", () => {
  it("rejects uppercase .XML entries exceeding 8 MiB in office archives", async () => {
    const zip = new JSZip();
    zip.file("ppt/slides/slide1.XML", new Uint8Array(8 * 1024 * 1024 + 1));
    const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    await expect(prepareOffice(bytes, "pptx")).rejects.toThrow(
      "The expanded document is too large to preview safely.",
    );
  });

  it("rejects uppercase .XML entries exceeding 8 MiB in encrypted OpenDocument manifests", async () => {
    const zip = new JSZip();
    const manifestXml =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">` +
      `<manifest:file-entry manifest:full-path="content.XML" manifest:size="${8 * 1024 * 1024 + 1}">` +
      `<manifest:encryption-data manifest:checksum-type="SHA1/1K" manifest:checksum="AAAAAAAAAAAAAAAAAAAAAAAAAAA=">` +
      `<manifest:algorithm manifest:algorithm-name="http://www.w3.org/2001/04/xmlenc#aes256-cbc" manifest:initialisation-vector="AAAAAAAAAAAAAAAAAAAAAA=="/>` +
      `<manifest:key-derivation manifest:key-derivation-name="PBKDF2" manifest:iteration-count="1" manifest:salt="AAAAAAAAAAAAAAAAAAAAAA=="/>` +
      `</manifest:encryption-data>` +
      `</manifest:file-entry>` +
      `</manifest:manifest>`;
    zip.file("META-INF/manifest.xml", manifestXml);
    await expect(unlockOpenDocument(zip, "open me")).rejects.toMatchObject({
      code: "office-too-large-expanded",
    });
  });
});
