// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { expect, it } from "vite-plus/test";
import { attachmentStoragePaths, extractedTextPath } from "../attachmentPaths.ts";
import { extractDocumentText } from "./documentTextWorker.ts";

function buildZip(parts: Readonly<Record<string, string>>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const data = Buffer.from(content);
    const filename = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(NodeZlib.crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(NodeZlib.crc32(data), 16);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt32LE(offset, 42);
    local.push(header, filename, data);
    central.push(directory, filename);
    offset += header.length + filename.length + data.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBuffer, end]);
}

async function withArchive<T>(
  extension: string,
  parts: Readonly<Record<string, string>>,
  run: (path: string) => Promise<T>,
): Promise<T> {
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cox-document-text-"));
  try {
    const path = NodePath.join(folder, `fixture.${extension}`);
    await NodeFSP.writeFile(path, buildZip(parts));
    return await run(path);
  } finally {
    await NodeFSP.rm(folder, { recursive: true, force: true });
  }
}

function expectInOrder(text: string, expected: readonly string[]) {
  let previous = -1;
  for (const value of expected) {
    const index = text.indexOf(value);
    expect(index, `${value} in ${text.slice(0, 400)}`).toBeGreaterThan(previous);
    previous = index;
  }
}

const mathRun = (value: string) => `<eq:r><eq:t>${value}</eq:t></eq:r>`;
const apply = (name: string, argument: string, properties = "") =>
  `<eq:func>${properties}<eq:fName>${mathRun(name)}</eq:fName><eq:e>${argument}</eq:e></eq:func>`;
const prescript = (base: string, lower: string, upper: string) =>
  `<eq:sPre><eq:sPrePr><eq:ctrlPr/></eq:sPrePr><eq:sub>${lower}</eq:sub><eq:sup>${upper}</eq:sup><eq:e>${base}</eq:e></eq:sPre>`;
const accent = (value: string, mark?: string) =>
  `<eq:acc>${mark === undefined ? "" : `<eq:accPr><eq:chr eq:val="${mark}"/></eq:accPr>`}<eq:e>${mathRun(value)}</eq:e></eq:acc>`;
const bar = (value: string, position?: string) =>
  `<eq:bar>${position === undefined ? "" : `<eq:barPr><eq:pos eq:val="${position}"/></eq:barPr>`}<eq:e>${mathRun(value)}</eq:e></eq:bar>`;
const limit = (kind: "Low" | "Upp", base: string, value: string) =>
  `<eq:lim${kind}><eq:e>${mathRun(base)}</eq:e><eq:lim>${mathRun(value)}</eq:lim></eq:lim${kind}>`;
const padding = `<eq:phant><eq:phantPr><eq:show eq:val="off"/></eq:phantPr><eq:e>${mathRun("−")}</eq:e></eq:phant>`;
const series = (symbol: string, operand = mathRun("i")) =>
  `<eq:nary><eq:naryPr><eq:chr eq:val="${symbol}"/></eq:naryPr><eq:sub>${mathRun("i=1")}</eq:sub>` +
  `<eq:sup>${mathRun("4")}</eq:sup><eq:e>${operand}</eq:e></eq:nary>`;
const boxed = `<eq:box><eq:e>${mathRun("i+1")}</eq:e></eq:box>`;
const equations = (...rows: string[]) =>
  `<eq:eqArr><eq:eqArrPr><eq:ctrlPr/></eq:eqArrPr>${rows.map((row) => `<eq:e>${row && mathRun(row)}</eq:e>`).join("")}</eq:eqArr>`;

it("extracts Word equation delimiters, n-ary operators, padding, accents, scripts, bars, limits and functions", async () => {
  const documentXml =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:eq="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>' +
    `<w:p><eq:oMath>${mathRun("2")}<eq:d><eq:e>${mathRun("3+4")}</eq:e></eq:d>${mathRun(" vs 23+4")}</eq:oMath></w:p>` +
    `<w:p><eq:oMath>${series("∏", boxed)}${mathRun(" vs ")}${series("∑")}${mathRun("+1")}</eq:oMath></w:p>` +
    `<w:p><eq:oMath>${mathRun("Signs: ")}${padding}${mathRun("42 vs ")}<eq:phant><eq:e>${mathRun("−")}</eq:e></eq:phant>${mathRun("42")}</eq:oMath></w:p>` +
    `<w:p><eq:oMath>${mathRun("x vs ")}${accent("x", "&#x307;")}${mathRun(" vs ")}${accent("x", "&#x308;")}</eq:oMath></w:p>` +
    `<w:p><eq:oMath>${prescript(mathRun("C"), mathRun("6"), mathRun("14"))}${mathRun(" vs ")}${prescript(mathRun("C"), mathRun("6"), mathRun("12"))}</eq:oMath></w:p>` +
    `<w:p><eq:oMath>${bar("x", "top")}${mathRun(" vs x vs ")}${bar("y")}</eq:oMath></w:p>` +
    `<w:p><eq:oMath><eq:func><eq:fName>${limit("Low", "lim", "n→∞")}</eq:fName><eq:e>${mathRun("a")}</eq:e></eq:func>${mathRun("=0")}</eq:oMath></w:p>` +
    `<w:p><eq:oMath>${apply("sin", mathRun("x"), "<eq:funcPr><eq:ctrlPr/></eq:funcPr>")}${mathRun(" vs sinx")}</eq:oMath></w:p>` +
    `<w:p><eq:oMath>${apply("cos", `<eq:d><eq:e>${mathRun("2x")}</eq:e></eq:d>`)}${mathRun(" vs ")}${apply("tan", mathRun("(θ)"))}</eq:oMath></w:p>` +
    `<w:p><eq:oMath>${equations("x+y=5", "x−y=1")}</eq:oMath></w:p>` +
    '<w:p><w:r><w:t>log</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>2</w:t></w:r>' +
    '<w:r><w:t>16 = 4; 10</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>-3</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Ca</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2+</w:t></w:r><w:r><w:t> and SO</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>4</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2−</w:t></w:r></w:p>' +
    "</w:body></w:document>";
  const extracted = await withArchive("docx", { "word/document.xml": documentXml }, (path) =>
    extractDocumentText(path, ".docx"),
  );
  expectInOrder(extracted, [
    "2(3+4) vs 23+4",
    "∏_(i=1)^4 (i+1) vs ∑_(i=1)^4 i+1",
    "Signs: 42 vs −42",
    "x vs x\u0307 vs x\u0308",
    "{}_6^14 C vs {}_6^12 C",
    "x\u0305 vs x vs y\u0332",
    "lim_(n→∞) a=0",
    "sin(x) vs sinx",
    "cos(2x) vs tan(θ)",
    "x+y=5; x−y=1",
    "log₂16 = 4; 10⁻³",
    "Ca²⁺ and SO₄²⁻",
  ]);
});

it("extracts PowerPoint raised charges, equation scripts, pads, accents, bars, limits, functions and arrays", async () => {
  const slideXml =
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:eq="http://purl.oclc.org/ooxml/officeDocument/math"><p:cSld><p:spTree><p:sp><p:txBody>' +
    '<a:p><a:r><a:t>10</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>6</a:t></a:r><a:r><a:t> vs 106 requests</a:t></a:r></a:p>' +
    '<a:p><a:r><a:t>10</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>−</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>3</a:t></a:r><a:r><a:t> vs 10−3</a:t></a:r></a:p>' +
    '<a:p><a:r><a:t>Ca</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>2+</a:t></a:r></a:p>' +
    '<a:p><a:r><a:t>10</a:t></a:r><a:r><a:rPr baseline="-25000"/><a:t>2</a:t></a:r><a:r><a:t> vs 102</a:t></a:r></a:p>' +
    `<a:p><eq:oMath><eq:sSubSup><eq:e>${mathRun("x")}</eq:e><eq:sub>${padding}</eq:sub><eq:sup>${mathRun("2")}</eq:sup></eq:sSubSup></eq:oMath></a:p>` +
    `<a:p><eq:oMath>${prescript(mathRun("T+U"), padding, mathRun("2j+1"))}</eq:oMath></a:p>` +
    `<a:p><eq:oMath>${accent("x+y")}${mathRun(" vs ")}${accent("x", "&#x20D7;")}</eq:oMath></a:p>` +
    `<a:p><eq:oMath>${bar("x+y", "top")}${mathRun(" vs x+y")}</eq:oMath></a:p>` +
    `<a:p><eq:oMath>${limit("Low", "max", "x∈S")}${mathRun(" vs ")}${limit("Upp", "y", "2")}</eq:oMath></a:p>` +
    `<a:p><eq:oMath>${apply("exp", mathRun("x") + mathRun("+") + mathRun("y"))}${mathRun(" vs ")}${apply("sin", apply("cos", mathRun("x")))}</eq:oMath></a:p>` +
    `<a:p><eq:oMath><eq:nary><eq:sub>${mathRun("0")}</eq:sub><eq:sup>${mathRun("1")}</eq:sup><eq:e>${mathRun("x")}</eq:e></eq:nary></eq:oMath></a:p>` +
    '<a:p><eq:oMath><eq:d><eq:dPr><eq:begChr eq:val="["/><eq:sepChr eq:val=","/><eq:endChr eq:val=")"/></eq:dPr>' +
    `<eq:e>${mathRun("0")}</eq:e><eq:e>${mathRun("1")}</eq:e></eq:d></eq:oMath></a:p>` +
    `<a:p><eq:oMath>${equations("2x=4", "", "y=3x")}</eq:oMath></a:p>` +
    "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>";
  const extracted = await withArchive(
    "pptx",
    {
      "ppt/presentation.xml":
        '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="a"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels":
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="a" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>',
      "ppt/slides/slide1.xml": slideXml,
    },
    (path) => extractDocumentText(path, ".pptx"),
  );
  expectInOrder(extracted, [
    "10⁶ vs 106 requests",
    "10⁻³ vs 10−3",
    "Ca²⁺",
    "10₂ vs 102",
    "x^2",
    "{}^(2j+1) (T+U)",
    "accent[◌\u0302](x+y) vs x\u20D7",
    "accent[◌\u0305](x+y) vs x+y",
    "max_(x∈S) vs y^2",
    "exp(x+y) vs sin(cos(x))",
    "∫_0^1 x",
    "[0,1)",
    "2x=4; y=3x",
  ]);
});

it("extracts OpenDocument text styles, raised charges and picture descriptions", async () => {
  const odtContent =
    '<office:document-content xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">' +
    '<office:automatic-styles><style:style style:name="Raised" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style>' +
    '<style:style style:name="Shift" style:family="text"><style:text-properties style:text-position="33% 80%"/></style:style>' +
    '<style:style style:name="Lowered" style:family="text"><style:text-properties style:text-position="sub 58%"/></style:style>' +
    '<style:style style:name="Drop" style:family="text"><style:text-properties style:text-position="-33% 58%"/></style:style>' +
    '<style:style style:name="Hidden" style:family="text"><style:text-properties text:display="none" style:text-position="super"/></style:style></office:automatic-styles>' +
    "<office:body><office:text>" +
    '<text:p>10<text:span text:style-name="Raised">3</text:span><text:span text:style-name="Hidden">4</text:span> L vs 103 L and 10<text:span text:style-name="Shift">−12</text:span> L, ' +
    '10<text:span text:style-name="Raised"><text:a>2</text:a></text:span> m and 10<text:span text:style-name="Raised">−</text:span><text:span text:style-name="Raised">6</text:span> m</text:p>' +
    '<text:p>log<text:span text:style-name="Lowered">2</text:span>16 = 4; H<text:span text:style-name="Drop">2</text:span>O; Ca<text:span text:style-name="Raised">2+</text:span></text:p>' +
    "</office:text></office:body></office:document-content>";
  const odt = await withArchive("odt", { "content.xml": odtContent }, (path) =>
    extractDocumentText(path, ".odt"),
  );
  expect(odt).toContain("10³ L vs 103 L and 10⁻¹² L, 10² m and 10⁻⁶ m");
  expect(odt).toContain("log₂16 = 4; H₂O; Ca²⁺");
  expect(odt).not.toContain("104");

  const odsContent =
    '<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">' +
    '<office:automatic-styles><style:style style:name="T1" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style>' +
    '<style:style style:name="T2" style:family="text"><style:text-properties text:display="none"/></style:style></office:automatic-styles>' +
    '<table:table table:name="Cargo&#xD;&#xA;East"><table:table-row><table:table-cell><text:p>Violet</text:p></table:table-cell><table:table-cell office:value="19"/>' +
    '<table:table-cell><text:p>10<text:span text:style-name="T1">6</text:span><text:span text:style-name="T2">Draft</text:span> m</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="1048575"><table:table-cell/></table:table-row></table:table>' +
    '<table:table table:name="Second"><table:table-row><table:table-cell><text:p>South</text:p></table:table-cell></table:table-row></table:table>' +
    "</office:document>";
  const ods = await withArchive("ods", { "content.xml": odsContent }, (path) =>
    extractDocumentText(path, ".ods"),
  );
  expectInOrder(ods, ["## Sheet: Cargo East\nViolet\t19\t10⁶ m", "## Sheet: Second\nSouth"]);
  expect(ods).not.toContain("Draft");

  const odpContent =
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:ooo="http://openoffice.org/2010/draw" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">' +
    '<office:automatic-styles><style:style style:name="T1" style:family="text"><style:text-properties style:text-position="33% 58%"/></style:style></office:automatic-styles>' +
    '<office:body><office:presentation><draw:page draw:name="Q4 &amp; Results">' +
    '<draw:custom-shape><text:p><loext:page-name xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0">&lt;slide-name&gt;</loext:page-name> / <text:page-number>&lt;number&gt;</text:page-number></text:p></draw:custom-shape>' +
    '<draw:custom-shape draw:name="Visible"><text:p>Visible slide text</text:p><text:p>10<text:span text:style-name="T1">6</text:span> vs 106 users, 10<text:span text:style-name="T1">−3</text:span> s</text:p></draw:custom-shape>' +
    '<draw:custom-shape draw:name="Draft" ooo:display="none"><text:p>Hidden draft</text:p></draw:custom-shape>' +
    '<presentation:notes><draw:frame presentation:class="notes"><draw:text-box><text:p>Speaker notes</text:p></draw:text-box></draw:frame></presentation:notes>' +
    '</draw:page><draw:page draw:name="page2"><text:p><text:page-name>&lt;slide-name&gt;</text:page-name> / <text:page-name>Cached title</text:page-name></text:p></draw:page></office:presentation></office:body></office:document-content>';
  const odp = await withArchive("odp", { "content.xml": odpContent }, (path) =>
    extractDocumentText(path, ".odp"),
  );
  expectInOrder(odp, [
    "## Slide 1\nQ4 & Results / 1\nVisible slide text\n10⁶ vs 106 users, 10⁻³ s\n\nNotes:\nSpeaker notes",
    "## Slide 2\nSlide 2 / Cached title",
  ]);
  expect(odp).not.toContain("Hidden draft");

  const frame = (description: string) =>
    '<draw:frame draw:name="Picture 2"><draw:image xlink:href="Pictures/1.png"><text:p/></draw:image>' +
    `<svg:desc>${description}</svg:desc></draw:frame>`;
  const descriptions = await withArchive(
    "odp",
    {
      "content.xml":
        '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink">' +
        '<office:body><office:presentation><draw:page draw:name="page1">' +
        "<draw:frame><draw:text-box><text:p>Quarterly results</text:p></draw:text-box></draw:frame>" +
        frame("photo.png") +
        frame("Weekly deliveries rose from 22 to 31") +
        frame("File: Proposed budget for next year") +
        frame("/orders returns the current customer’s orders") +
        frame("See the revised wiring diagram in diagrams/flow.png") +
        "</draw:page></office:presentation></office:body></office:document-content>",
    },
    (path) => extractDocumentText(path, ".odp"),
  );
  expect(descriptions).toContain("Quarterly results");
  expect(descriptions).toContain("Weekly deliveries rose from 22 to 31");
  expect(descriptions).toContain("File: Proposed budget for next year");
  expect(descriptions).toContain("/orders returns the current customer’s orders");
  expect(descriptions).toContain("See the revised wiring diagram in diagrams/flow.png");
  expect(descriptions).not.toContain("photo.png");
});

it("keeps Excel raised and lowered numbers in shared strings", async () => {
  const extracted = await withArchive(
    "xlsx",
    {
      "xl/workbook.xml":
        '<workbook><sheets><sheet name="Inventory_x000A_West&#x9;9" r:id="a"/><sheet name="Flags" r:id="b"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="a" Target="worksheets/a.xml"/><Relationship Id="b" Target="worksheets/b.xml"/><Relationship Id="s" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
      "xl/sharedStrings.xml":
        "<sst><si><t>Lantern</t></si>" +
        '<si><r><rPr><sz val="10"/></rPr><t xml:space="preserve">Cells (×10</t></r><r><rPr><vertAlign val="superscript"/><sz val="10"/></rPr><t xml:space="preserve">6</t></r><r><rPr><sz val="10"/></rPr><t xml:space="preserve">) vs 106</t></r></si>' +
        '<si><r><t>H</t></r><r><rPr><vertAlign val="subscript"/></rPr><t>2</t></r><r><t>O, 1</t></r><r><rPr><vertAlign val="superscript"/></rPr><t>st</t></r></si></sst>',
      "xl/styles.xml":
        '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd&#xA;&#x9;hh:mm"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>',
      "xl/worksheets/a.xml":
        '<worksheet><row><c t="s"><v>0</v></c><c><f>SUM(11,22)</f><v>33</v></c></row>' +
        '<row><c t="s"><v>1</v></c><c t="s"><v>2</v></c></row></worksheet>',
      "xl/worksheets/b.xml": '<worksheet><row><c r="A1" t="b"><v>1</v></c></row></worksheet>',
    },
    (path) => extractDocumentText(path, ".xlsx"),
  );
  expect(extracted).toContain(
    "## Sheet: Inventory West 9\nLantern\t33\nCells (×10⁶) vs 106\tH₂O, 1st",
  );
});

it("keeps EPUB MathML tables, phantoms, scripts, operator limits and SVG labels distinct", async () => {
  const xhtml =
    "<!DOCTYPE html><html><body>" +
    '<table><tr><th>A = <math xmlns="http://www.w3.org/1998/Math/MathML"><mo>(</mo><mtable>' +
    "<mtr><mtd><mn>1</mn></mtd><mtd><mn>2</mn></mtd></mtr>" +
    "<mtr><mtd/><mtd><mn>3</mn></mtd></mtr></mtable><mo>)</mo></math></th>" +
    '<td><math xmlns="http://www.w3.org/1998/Math/MathML"><mtable>' +
    "<mtr><mtd><mtext>1 2</mtext></mtd><mtd><mtext>1, 2</mtext></mtd></mtr>" +
    "<mtr><mtd><mtext>&quot;1, 2&quot;</mtext></mtd>" +
    "<mtd><mtext>A, </mtext><mtable><mtr><mtd><mtext>1, 2</mtext></mtd>" +
    "<mtd><mn>3</mn></mtd></mtr></mtable></mtd></mtr></mtable></math></td></tr></table>" +
    '<p>Changes: <math xmlns="http://www.w3.org/1998/Math/MathML"><mphantom><mo>−</mo></mphantom><mn>42</mn><mo>,</mo><mo>−</mo><mn>42</mn><mphantom><mn>0</mn></mphantom><mn>7</mn></math>.</p>' +
    '<p>Padded scripts: <math xmlns="http://www.w3.org/1998/Math/MathML">' +
    "<msubsup><mi>x</mi><mphantom><mn>1</mn></mphantom><mn>2</mn></msubsup><mo>+</mo>" +
    "<msubsup><mi>x</mi><mi>i</mi><mphantom><mn>2</mn></mphantom></msubsup><mo>+</mo>" +
    "<msup><mi>f</mi><mrow><mphantom><mn>1</mn></mphantom><mo>′</mo></mrow></msup></math>.</p>" +
    '<p>Series: <math xmlns="http://www.w3.org/1998/Math/MathML">' +
    "<munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mn>234</mn></munderover><mi>i</mi>" +
    "<mo>+</mo><munder><mo>∏</mo><mi>k</mi></munder><mover><mi>x</mi><mo>→</mo></mover>" +
    '<mo>+</mo><mover accent="TRUE"><mo>∫</mo><mo>¯</mo></mover></math>.</p>' +
    '<p><math xmlns="http://www.w3.org/1998/Math/MathML"><mtable><mtr>' +
    "<mtd><mtext>1; 2</mtext></mtd><mtd><mo>[</mo><mi>empty</mi><mo>]</mo>" +
    '<mtext><script xmlns="http://www.w3.org/1999/xhtml">x</script></mtext></mtd></mtr>' +
    "<mtr><mtd><mn>1</mn></mtd><mtd><mn>23</mn></mtd></mtr>" +
    "<mtr><mtd><mn>4</mn></mtd><mtd/></mtr></mtable></math></p></body></html>";
  const extracted = await withArchive(
    "epub",
    {
      "META-INF/container.xml": '<container><rootfile full-path="OEBPS/book.opf"/></container>',
      "OEBPS/book.opf":
        '<package><manifest><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>',
      "OEBPS/a.xhtml": xhtml,
    },
    (path) => extractDocumentText(path, ".epub"),
  );
  expectInOrder(extracted, [
    'A = (1, 2; [empty], 3)\t1 2, "1, 2"; """1, 2""", "A, (""1, 2"", 3)"',
    "Changes: 42,−42 7.",
    "Padded scripts: x^2+x_i+f′.",
    "Series: ∑_(i=1)^234 i+∏_k x→+∫¯.",
    '"1; 2"\t"[empty]"; 1\t23; 4\t[empty]',
  ]);

  const svgCases = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml":
      '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    "OEBPS/book.opf":
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">' +
      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">pier-map</dc:identifier><dc:title>Pier map</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>' +
      '<manifest><item id="ch" href="chart.xhtml" media-type="application/xhtml+xml"/><item id="map" href="map.svg" media-type="image/svg+xml"/><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>' +
      '<spine><itemref idref="ch"/><itemref idref="map"/></spine></package>',
    "OEBPS/chart.xhtml":
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:s="http://www.w3.org/2000/svg"><head><title>Routes</title></head><body>' +
      "<p>Price: <s:svg><s:text>$</s:text></s:svg>5</p>" +
      '<figure><s:svg viewBox="0 0 200 70"><s:svg width="90" height="40"><s:text x="12" y="25">56</s:text><s:text x="72" y="25">78</s:text></s:svg><s:svg style="display:none!important"><s:text>hidden port</s:text></s:svg><s:g><s:text x="120" y="55">90</s:text></s:g></s:svg></figure></body></html>',
    "OEBPS/map.svg":
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 70">' +
      '<text x="12" y="25"><tspan>1</tspan><tspan>2</tspan></text><svg x="36" y="0" width="100" height="70"><text x="12" y="25">34</text><text x="52" y="25">56</text></svg><text x="120" y="55">78</text></svg>',
    "OEBPS/nav.xhtml":
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="chart.xhtml">Routes</a></li><li><a href="map.svg">Piers</a></li></ol></nav></body></html>',
  };
  await withArchive("epub", svgCases, async (path) => {
    expect(await extractDocumentText(path, ".epub")).toBe(
      "## Chapter 1\nPrice: $5\n56\n78\n90\n\n## Chapter 2\n12\n34\n56\n78",
    );
    expect(extractedTextPath(path)).toBe(`${path.slice(0, -5)}.epub-v22.txt`);
    expect(attachmentStoragePaths(path)).toContain(`${path.slice(0, -5)}.epub-v21.txt`);
  });
});

it("keeps RTF raised and lowered digits and uses the current sidecar", async () => {
  const cases = [
    [
      "raised-and-lowered",
      String.raw`{\rtf1\ansi Area 10{\super 6} m, Ca{\super 2+}, H{\sub 2}O, x{\super n-1} and 10{\up6 -3}; E = mc\super 2\nosupersub  exactly\par}`,
      "Area 10⁶ m, Ca²⁺, H₂O, xn-1 and 10⁻³; E = mc² exactly",
    ],
    [
      "libreoffice-raised-and-lowered",
      "{\\rtf1\\ansi Ca}{\\cs22\\super\r\n2+}{\r\n and H}{\\cs23\\sub\r\n2}{\r\nO, x}{\\cs22\\super\r\nn-1}\r\n\\par }",
      "Ca²⁺ and H₂O, xn-1",
    ],
  ] as const;
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cox-rtf-script-"));
  try {
    for (const [name, source, expected] of cases) {
      const path = NodePath.join(folder, `${name}.rtf`);
      await NodeFSP.writeFile(path, source);
      expect(await extractDocumentText(path, ".rtf")).toBe(expected);
      expect(extractedTextPath(path)).toBe(`${path}-v10.txt`);
      expect(attachmentStoragePaths(path)).toContain(`${path}-v9.txt`);
    }
  } finally {
    await NodeFSP.rm(folder, { recursive: true, force: true });
  }
});

it("extracts a Word caption with a text box table without dropping the document", async () => {
  const documentXml =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wps="urn:wps"><w:body>' +
    '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
    '<wp:docPr descr="Sales chart"/>' +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr descr="./icon.png"/></pic:nvPicPr></pic:pic>' +
    "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>" +
    '<w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr><w:r><w:t>Sales chart</w:t></w:r>' +
    "<w:r><w:drawing><wps:wsp><wps:txbx><w:txbxContent>" +
    "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Q1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
    "</w:txbxContent></wps:txbx></wps:wsp></w:drawing></w:r></w:p>" +
    "<w:p><w:r><w:t>Body text after figure.</w:t></w:r></w:p>" +
    "</w:body></w:document>";
  const extracted = await withArchive("docx", { "word/document.xml": documentXml }, (path) =>
    extractDocumentText(path, ".docx"),
  );
  expect(extracted).toContain("Body text after figure.");
  expect(extracted).toContain("Item\tQ1");
  expect(extracted).not.toContain("[Skipped document part:");
});

it("selects the current sidecar for every versioned attachment format", () => {
  const base = "/attachments/sample";
  const cases = [
    [".odt", "-v11.txt"],
    [".odp", "-v7.txt"],
    [".ods", "-v4.txt"],
    [".xlsx", "-v4.txt"],
    [".ipynb", "-v6.txt"],
    [".epub", "-v22.txt"],
    [".rtf", "-v10.txt"],
    [".docx", "-v28.txt"],
    [".pptx", "-v24.txt"],
  ] as const;
  for (const [extension, suffix] of cases) {
    const path = `${base}${extension}`;
    expect(extractedTextPath(path)).toBe(`${path}${suffix}`);
    expect(attachmentStoragePaths(path)).toEqual(
      expect.arrayContaining([path, `${path}${suffix}`, `${path}.txt`]),
    );
  }
  expect(attachmentStoragePaths(`${base}.docx`)).toContain(`${base}.docx-v19.txt`);
  expect(attachmentStoragePaths(`${base}.pptx`)).toContain(`${base}.pptx-v18.txt`);
  expect(attachmentStoragePaths(`${base}.epub`)).toContain(`${base}.epub-v11.txt`);
  expect(attachmentStoragePaths(`${base}.epub`)).toContain(`${base}.epub-v8.txt`);
  expect(attachmentStoragePaths(`${base}.odt`)).toContain(`${base}.odt-v5.txt`);
  expect(attachmentStoragePaths(`${base}.ods`)).toContain(`${base}.ods-v3.txt`);
  expect(attachmentStoragePaths(`${base}.xlsx`)).toContain(`${base}.xlsx-v3.txt`);
  expect(attachmentStoragePaths(`${base}.rtf`)).toContain(`${base}.rtf-v7.txt`);
});
