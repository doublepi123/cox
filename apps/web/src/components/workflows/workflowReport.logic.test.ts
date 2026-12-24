import { describe, expect, it } from "vite-plus/test";

import {
  REPORT_LONG_VALUE_CHARS,
  REPORT_TABLE_MAX_COLUMNS,
  buildWorkflowReport,
  filterReportRows,
  formatReportJson,
  humanizeReportKey,
  isCategoryKey,
  isCodeLikeValue,
  isLongReportText,
  linkSegments,
  reportFactsFromRecord,
  reportTone,
  similarRecordRows,
  type ReportValue,
} from "./workflowReport.logic";

const recommendations = [
  {
    title: "Adopt caching",
    recommendation: "adopt",
    priority: "high",
    rationale: "Cuts latency",
    files: ["src/cache.ts"],
  },
  {
    title: "Drop legacy",
    recommendation: "skip",
    priority: "low",
    rationale: "No callers",
    files: [],
  },
  {
    title: "Add tests",
    recommendation: "adopt",
    priority: "high",
  },
] as const;

describe("humanizeReportKey", () => {
  it("turns object keys into readable labels", () => {
    expect(humanizeReportKey("recommendations")).toBe("Recommendations");
    expect(humanizeReportKey("next_steps")).toBe("Next Steps");
    expect(humanizeReportKey("filePath")).toBe("File Path");
    expect(humanizeReportKey("apiUrl")).toBe("API URL");
    expect(humanizeReportKey("")).toBe("");
  });
});

describe("reportTone", () => {
  it.each([
    ["approve", "success"],
    ["recommended", "success"],
    ["done", "success"],
    [true, "success"],
    ["fix-first", "warning"],
    ["needs work", "warning"],
    ["medium", "warning"],
    ["unknown", "warning"],
    ["info", "info"],
    ["reject", "error"],
    ["not-recommended", "error"],
    ["high", "error"],
    ["failed", "error"],
    [false, "error"],
    ["mystery", "neutral"],
    [2, "neutral"],
    [null, "neutral"],
    [undefined, "neutral"],
  ] as const)("tones %s as %s", (value, tone) => {
    expect(reportTone(value)).toBe(tone);
  });

  it("recognizes category keys in their common spellings", () => {
    expect(isCategoryKey("verdict")).toBe(true);
    expect(isCategoryKey("recommendationType")).toBe(true);
    expect(isCategoryKey("recommendation_type")).toBe(true);
    expect(isCategoryKey("priority")).toBe(true);
    expect(isCategoryKey("title")).toBe(false);
  });
});

describe("isCodeLikeValue", () => {
  it("recognizes links, paths, file references and identifiers", () => {
    expect(isCodeLikeValue("https://example.com/review")).toBe(true);
    expect(isCodeLikeValue("src/components/Report.tsx")).toBe(true);
    expect(isCodeLikeValue("README.md")).toBe(true);
    expect(isCodeLikeValue("src/report.ts:42")).toBe(true);
    expect(isCodeLikeValue("deadbeef")).toBe(true);
    expect(isCodeLikeValue("feature/faster-cache")).toBe(true);
    expect(isCodeLikeValue("#123")).toBe(true);
    expect(isCodeLikeValue("abc", "runId")).toBe(true);
    expect(isCodeLikeValue("git status --short", "command")).toBe(true);
  });

  it("leaves prose and long values alone", () => {
    expect(isCodeLikeValue("merged as ba6ac7")).toBe(false);
    expect(isCodeLikeValue("This is a sentence.")).toBe(false);
    expect(isCodeLikeValue("two\nlines")).toBe(false);
    expect(isCodeLikeValue("x".repeat(3000))).toBe(false);
    expect(isCodeLikeValue("git status --short", "message")).toBe(false);
  });
});

describe("linkSegments", () => {
  it("splits web links out of plain text and keeps trailing punctuation readable", () => {
    expect(linkSegments("See https://example.com/a?x=1, then.")).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", text: "https://example.com/a?x=1", href: "https://example.com/a?x=1" },
      { kind: "text", text: ", then." },
    ]);
    expect(linkSegments("https://one.test and http://two.test/path")).toEqual([
      { kind: "link", text: "https://one.test", href: "https://one.test" },
      { kind: "text", text: " and " },
      { kind: "link", text: "http://two.test/path", href: "http://two.test/path" },
    ]);
  });

  it("keeps balanced parentheses and ignores non-web schemes", () => {
    expect(linkSegments("(https://example.com/path_(1))")).toEqual([
      { kind: "text", text: "(" },
      { kind: "link", text: "https://example.com/path_(1)", href: "https://example.com/path_(1)" },
      { kind: "text", text: ")" },
    ]);
    expect(linkSegments("javascript:alert(1)")).toEqual([
      { kind: "text", text: "javascript:alert(1)" },
    ]);
    expect(linkSegments("")).toEqual([]);
  });
});

describe("isLongReportText", () => {
  it("uses both the character and line limits", () => {
    expect(isLongReportText("x".repeat(REPORT_LONG_VALUE_CHARS))).toBe(false);
    expect(isLongReportText("x".repeat(REPORT_LONG_VALUE_CHARS + 1))).toBe(true);
    expect(isLongReportText("one\ntwo\nthree\nfour\nfive\nsix")).toBe(false);
    expect(isLongReportText("one\ntwo\nthree\nfour\nfive\nsix\nseven")).toBe(true);
  });
});

describe("formatReportJson", () => {
  it("pretty prints JSON and keeps scalar results valid JSON", () => {
    expect(formatReportJson({ verdict: "approve", count: 2 })).toBe(
      '{\n  "verdict": "approve",\n  "count": 2\n}',
    );
    expect(formatReportJson("done")).toBe('"done"');
    expect(formatReportJson(null)).toBe("null");
  });
});

describe("buildWorkflowReport", () => {
  it("renders string results and report fields as Markdown", () => {
    const stringModel = buildWorkflowReport("## Verdict\n\nShip it.");
    expect(stringModel.markdown).toBe("## Verdict\n\nShip it.");
    expect(stringModel.empty).toBe(false);
    const objectModel = buildWorkflowReport({
      report: "All checks passed.",
      verdict: "approve",
    });
    expect(objectModel.markdown).toBe("All checks passed.");
    expect(objectModel.badges).toEqual([
      { key: "verdict", label: "Verdict", value: "approve", tone: "success" },
    ]);
    expect(objectModel.facts).toEqual([]);
    expect(buildWorkflowReport({ summary: "Done." }).markdown).toBe("Done.");
    expect(buildWorkflowReport({ markdown: 4 }).markdown).toBeNull();
  });

  it("treats null, blank strings and empty objects as empty", () => {
    for (const result of [null, "", "   ", {}] as const) {
      const model = buildWorkflowReport(result);
      expect(model.empty).toBe(true);
      expect(model.markdown).toBeNull();
      expect(model.tables).toEqual([]);
    }
    expect(buildWorkflowReport(null).rawJson).toBe("null");
  });

  it("keeps nested objects, arrays and long scalar values as facts", () => {
    const long = "detail ".repeat(60).trim();
    const model = buildWorkflowReport({
      verdict: "reject",
      note: "line one\nline two",
      detail: long,
      nested: { branch: "feature/foo", attempts: 2, meta: { ok: true } },
      files: ["src/a.ts", "src/b.ts"],
    });
    expect(model.badges).toEqual([
      { key: "verdict", label: "Verdict", value: "reject", tone: "error" },
    ]);
    expect(model.facts.map((fact) => fact.key)).toEqual(["note", "detail", "nested", "files"]);
    const detail = model.facts.find((fact) => fact.key === "detail");
    expect(detail?.value).toMatchObject({ kind: "text", text: long, long: true });
    const nested = model.facts.find((fact) => fact.key === "nested");
    expect(nested?.value.kind).toBe("object");
    if (nested?.value.kind !== "object") throw new Error("expected nested object");
    expect(nested.value.entries.map((entry) => entry.key)).toEqual(["branch", "attempts", "meta"]);
    expect(nested.value.entries[0]?.value).toMatchObject({ kind: "code", text: "feature/foo" });
    const meta = nested.value.entries[2]?.value;
    expect(meta?.kind).toBe("object");
    if (meta?.kind !== "object") throw new Error("expected meta object");
    expect(meta.entries[0]?.value).toMatchObject({ kind: "boolean", value: true });
    const files = model.facts.find((fact) => fact.key === "files");
    expect(files?.value.kind).toBe("array");
    if (files?.value.kind !== "array") throw new Error("expected files array");
    expect(files.value.items).toEqual([
      { kind: "code", text: "src/a.ts", long: false },
      { kind: "code", text: "src/b.ts", long: false },
    ]);
  });

  it("turns similar record arrays, including result.recommendations, into tables", () => {
    const model = buildWorkflowReport({
      summary: "Review done.",
      verdict: "fix-first",
      recommendations,
    });
    expect(model.markdown).toBe("Review done.");
    expect(model.badges).toEqual([
      { key: "verdict", label: "Verdict", value: "fix-first", tone: "warning" },
    ]);
    expect(model.tables).toHaveLength(1);
    const table = model.tables[0]!;
    expect(table.key).toBe("recommendations");
    expect(table.title).toBe("Recommendations");
    expect(table.columns.map((column) => column.key)).toEqual([
      "title",
      "recommendation",
      "priority",
      "rationale",
      "files",
    ]);
    expect(table.columns.map((column) => column.categorical)).toEqual([
      false,
      true,
      true,
      false,
      false,
    ]);
    expect(table.rows).toHaveLength(3);
    expect(table.rows[0]).toMatchObject({
      id: "row-0",
      label: "Adopt caching",
    });
    expect(table.rows[0]?.cells[1]).toEqual({
      kind: "category",
      text: "adopt",
      tone: "success",
    });
    expect(table.rows[1]?.cells[2]).toEqual({
      kind: "category",
      text: "low",
      tone: "success",
    });
    expect(table.rows[2]?.cells[4]).toEqual({ kind: "missing" });
    expect(table.facets).toEqual([
      {
        key: "recommendation",
        label: "Recommendation",
        total: 3,
        values: [
          { value: "adopt", tone: "success", count: 2 },
          { value: "skip", tone: "neutral", count: 1 },
        ],
      },
      {
        key: "priority",
        label: "Priority",
        total: 3,
        values: [
          { value: "high", tone: "error", count: 2 },
          { value: "low", tone: "success", count: 1 },
        ],
      },
    ]);
    expect(filterReportRows(table, { recommendation: "adopt" }).map((row) => row.label)).toEqual([
      "Adopt caching",
      "Add tests",
    ]);
    expect(filterReportRows(table, { recommendation: "adopt", priority: "low" })).toEqual([]);
    expect(filterReportRows(table, { recommendation: "missing" })).toHaveLength(3);
    expect(filterReportRows(table, {})).toHaveLength(3);
  });

  it("handles root record arrays, scalars and mixed arrays", () => {
    const tableModel = buildWorkflowReport([
      { name: "First", status: "ok" },
      { name: "Second", status: "failed" },
    ]);
    expect(tableModel.tables).toHaveLength(1);
    expect(tableModel.tables[0]?.key).toBe("items");
    expect(tableModel.tables[0]?.title).toBe("Items");
    expect(tableModel.tables[0]?.rows.map((row) => row.label)).toEqual(["First", "Second"]);
    expect(tableModel.tables[0]?.facets[0]?.values).toEqual([
      { value: "failed", tone: "error", count: 1 },
      { value: "ok", tone: "success", count: 1 },
    ]);

    const scalarModel = buildWorkflowReport(42);
    expect(scalarModel.rootValue).toEqual({ kind: "number", text: "42" });
    expect(scalarModel.facts).toEqual([]);

    const arrayModel = buildWorkflowReport(["alpha", "beta"]);
    expect(arrayModel.rootValue).toMatchObject({ kind: "array" });
    expect(arrayModel.tables).toEqual([]);

    const mixedModel = buildWorkflowReport([{ a: 1 }, "x"]);
    expect(mixedModel.tables).toEqual([]);
    expect(mixedModel.rootValue).toMatchObject({ kind: "array" });
  });

  it("limits table columns while keeping every field in the record", () => {
    const row: Record<string, string> = {};
    for (let index = 0; index < REPORT_TABLE_MAX_COLUMNS + 2; index += 1) {
      row[`column${index}`] = `value ${index}`;
    }
    const model = buildWorkflowReport({ rows: [row] });
    const table = model.tables[0]!;
    expect(table.columns).toHaveLength(REPORT_TABLE_MAX_COLUMNS);
    expect(Object.keys(table.rows[0]!.record)).toHaveLength(REPORT_TABLE_MAX_COLUMNS + 2);
    expect(reportFactsFromRecord(table.rows[0]!.record)).toHaveLength(REPORT_TABLE_MAX_COLUMNS + 2);
  });

  it("keeps single-value category cells as badges without a facet", () => {
    const model = buildWorkflowReport({
      items: [
        { title: "One", verdict: "approve" },
        { title: "Two", verdict: "approve" },
      ],
    });
    const table = model.tables[0]!;
    expect(table.facets).toEqual([]);
    expect(table.rows[0]?.cells[1]).toMatchObject({ kind: "category", text: "approve" });
    expect(table.rows[0]?.cells[0]).toMatchObject({ kind: "text", text: "One" });
  });

  it("does not recurse into nested markdown or proposal objects", () => {
    const model = buildWorkflowReport({
      proposal: {
        markdown: "# Inner proposal",
        result: {
          proposal: { markdown: "# Deeper proposal" },
        },
      },
      html: "<script>alert(1)</script>",
    });
    expect(model.markdown).toBeNull();
    expect(model.facts.map((fact) => fact.key)).toEqual(["proposal", "html"]);
    expect(model.facts[0]?.value.kind).toBe("object");
    expect(model.facts[1]?.value).toMatchObject({
      kind: "text",
      text: "<script>alert(1)</script>",
    });
    if (model.facts[0]?.value.kind !== "object") throw new Error("expected proposal object");
    const innerMarkdown = model.facts[0].value.entries[0];
    expect(innerMarkdown?.key).toBe("markdown");
    expect(innerMarkdown?.value.kind).toBe("text");
  });

  it("stops expanding very deep values as JSON", () => {
    let value: unknown = "bottom";
    for (let index = 0; index < 12; index += 1) {
      value = { child: value };
    }
    const model = buildWorkflowReport({ deep: value as never });
    let current: ReportValue | undefined = model.facts[0]?.value;
    let jsonSeen = false;
    for (let index = 0; index < 20 && current !== undefined; index += 1) {
      if (current.kind === "json") {
        jsonSeen = true;
        break;
      }
      current = current.kind === "object" ? current.entries[0]?.value : undefined;
    }
    expect(jsonSeen).toBe(true);
  });
});

describe("similarRecordRows", () => {
  it("accepts similar rows and rejects unrelated objects or scalars", () => {
    expect(similarRecordRows([{ a: 1 }, { a: 2 }])).toHaveLength(2);
    expect(similarRecordRows([{ a: 1 }, { a: 2 }, { a: 3 }])).toHaveLength(3);
    expect(similarRecordRows([{ a: 1 }, { b: 2 }, { c: 3 }])).toBeNull();
    expect(similarRecordRows([{ a: 1, b: 2 }, { a: 2, b: 3 }, { c: 4 }, { d: 5 }])).toBeNull();
    expect(similarRecordRows([{}, {}])).toBeNull();
    expect(similarRecordRows([])).toBeNull();
    expect(similarRecordRows(["a", "b"])).toBeNull();
    expect(similarRecordRows([{ a: 1 }, "b"])).toBeNull();
  });
});

describe("reportFactsFromRecord", () => {
  it("derives labels and category tones for row details", () => {
    expect(reportFactsFromRecord({ verdict: "approve", count: 2 })).toEqual([
      {
        key: "verdict",
        label: "Verdict",
        value: { kind: "category", text: "approve", tone: "success" },
      },
      { key: "count", label: "Count", value: { kind: "number", text: "2" } },
    ]);
  });
});
