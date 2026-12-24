import type * as Schema from "effect/Schema";

export type ReportTone = "success" | "error" | "warning" | "info" | "neutral";

export interface ReportLinkSegment {
  readonly kind: "text" | "link";
  readonly text: string;
  readonly href?: string;
}

export interface ReportFact {
  readonly key: string;
  readonly label: string;
  readonly value: ReportValue;
}

export type ReportValue =
  | { readonly kind: "text"; readonly text: string; readonly long: boolean }
  | { readonly kind: "code"; readonly text: string; readonly long: boolean }
  | { readonly kind: "json"; readonly text: string; readonly long: boolean }
  | { readonly kind: "number"; readonly text: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "null" }
  | { readonly kind: "missing" }
  | { readonly kind: "category"; readonly text: string; readonly tone: ReportTone }
  | { readonly kind: "array"; readonly items: readonly ReportValue[] }
  | { readonly kind: "object"; readonly entries: readonly ReportFact[] };

export interface ReportCategoryField {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly tone: ReportTone;
}

export interface ReportTableColumn {
  readonly key: string;
  readonly label: string;
  readonly categorical: boolean;
}

export interface ReportTableFacetValue {
  readonly value: string;
  readonly tone: ReportTone;
  readonly count: number;
}

export interface ReportTableFacet {
  readonly key: string;
  readonly label: string;
  readonly total: number;
  readonly values: readonly ReportTableFacetValue[];
}

export interface ReportTableRow {
  readonly id: string;
  readonly record: Readonly<Record<string, Schema.Json>>;
  readonly cells: readonly ReportValue[];
  readonly label: string | null;
}

export interface ReportTable {
  readonly key: string;
  readonly title: string;
  readonly columns: readonly ReportTableColumn[];
  readonly rows: readonly ReportTableRow[];
  readonly facets: readonly ReportTableFacet[];
}

export interface WorkflowReportModel {
  readonly markdown: string | null;
  readonly badges: readonly ReportCategoryField[];
  readonly facts: readonly ReportFact[];
  readonly tables: readonly ReportTable[];
  readonly rootValue: ReportValue | null;
  readonly rawJson: string;
  readonly empty: boolean;
}

export const REPORT_LONG_VALUE_CHARS = 280;
export const REPORT_LONG_VALUE_LINES = 6;
export const REPORT_TABLE_MAX_COLUMNS = 6;
export const REPORT_COMPACT_TABLE_ROWS = 5;
const REPORT_MAX_DEPTH = 8;
const MARKDOWN_REPORT_KEYS = ["report", "markdown", "summary", "conclusion"] as const;
const CATEGORY_KEYS: Readonly<Record<string, true>> = Object.fromEntries(
  [
    "action",
    "category",
    "complexity",
    "confidence",
    "decision",
    "effort",
    "grade",
    "impact",
    "kind",
    "level",
    "outcome",
    "priority",
    "rating",
    "recommendation",
    "recommendation_type",
    "recommendations",
    "result_status",
    "risk",
    "severity",
    "state",
    "status",
    "tier",
    "type",
    "verdict",
  ].map((value) => [value, true] as const),
);
const POSITIVE_TONES: Readonly<Record<string, true>> = Object.fromEntries(
  [
    "accept",
    "accepted",
    "add",
    "adopt",
    "adopted",
    "apply",
    "approve",
    "approved",
    "complete",
    "completed",
    "done",
    "good",
    "keep",
    "low",
    "merge",
    "merged",
    "ok",
    "okay",
    "pass",
    "passed",
    "ready",
    "recommend",
    "recommended",
    "ship",
    "shipped",
    "success",
    "succeeded",
    "true",
    "yes",
  ].map((value) => [value, true] as const),
);
const NEGATIVE_TONES: Readonly<Record<string, true>> = Object.fromEntries(
  [
    "abort",
    "aborted",
    "block",
    "blocked",
    "broken",
    "cancel",
    "canceled",
    "cancelled",
    "critical",
    "decline",
    "declined",
    "delete",
    "denied",
    "deny",
    "error",
    "fail",
    "failed",
    "false",
    "high",
    "no",
    "not",
    "reject",
    "rejected",
    "remove",
    "urgent",
  ].map((value) => [value, true] as const),
);
const WARNING_TONES: Readonly<Record<string, true>> = Object.fromEntries(
  [
    "caution",
    "cautious",
    "fix",
    "fix-first",
    "hold",
    "later",
    "maybe",
    "medium",
    "moderate",
    "needs",
    "partial",
    "pending",
    "review",
    "risk",
    "stale",
    "unknown",
    "warn",
    "warning",
  ].map((value) => [value, true] as const),
);
const INFO_TONES: Readonly<Record<string, true>> = Object.fromEntries(
  ["info", "note", "notice", "suggestion"].map((value) => [value, true] as const),
);
const CODE_KEY_TOKENS: Readonly<Record<string, true>> = Object.fromEntries(
  [
    "branch",
    "cmd",
    "code",
    "command",
    "commit",
    "cwd",
    "destination",
    "dir",
    "directory",
    "endpoint",
    "file",
    "filename",
    "filepath",
    "fingerprint",
    "hash",
    "href",
    "id",
    "link",
    "module",
    "path",
    "ref",
    "script",
    "sha",
    "symbol",
    "uri",
    "url",
  ].map((value) => [value, true] as const),
);

const ACRONYMS: Readonly<Record<string, string>> = {
  api: "API",
  cpu: "CPU",
  http: "HTTP",
  https: "HTTPS",
  id: "ID",
  json: "JSON",
  sql: "SQL",
  uri: "URI",
  url: "URL",
};

function normalizeKey(key: string): string {
  return key
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[\s.-]+/g, "_")
    .toLowerCase();
}

export function humanizeReportKey(key: string): string {
  if (key === "") return "";
  const words = key
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter((word) => word.length > 0);
  return words
    .map((word) => {
      const lower = word.toLowerCase();
      const acronym = ACRONYMS[lower];
      if (acronym !== undefined) return acronym;
      return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
    })
    .join(" ");
}

export function isCategoryKey(key: string): boolean {
  return CATEGORY_KEYS[normalizeKey(key)] === true;
}

export function reportTone(value: Schema.Json | undefined): ReportTone {
  if (typeof value === "boolean") return value ? "success" : "error";
  if (typeof value === "number") return "neutral";
  if (typeof value !== "string") return "neutral";
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
  if (normalized === "") return "neutral";
  if (NEGATIVE_TONES[normalized] === true) return "error";
  const tokens = normalized.split("-").filter((token) => token.length > 0);
  if (tokens.some((token) => NEGATIVE_TONES[token] === true)) return "error";
  if (WARNING_TONES[normalized] === true || tokens.some((token) => WARNING_TONES[token] === true)) {
    return "warning";
  }
  if (
    POSITIVE_TONES[normalized] === true ||
    tokens.some((token) => POSITIVE_TONES[token] === true)
  ) {
    return "success";
  }
  if (INFO_TONES[normalized] === true || tokens.some((token) => INFO_TONES[token] === true)) {
    return "info";
  }
  return "neutral";
}

export function formatReportJson(value: Schema.Json): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function isLongReportText(text: string): boolean {
  return text.length > REPORT_LONG_VALUE_CHARS || text.split("\n").length > REPORT_LONG_VALUE_LINES;
}

function countCharacter(text: string, character: string): number {
  let count = 0;
  for (const candidate of text) {
    if (candidate === character) count += 1;
  }
  return count;
}

export function linkSegments(text: string): readonly ReportLinkSegment[] {
  if (text === "") return [];
  const segments: ReportLinkSegment[] = [];
  const pattern = /https?:\/\/[^\s<>"'`]+/gi;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    const matched = match[0];
    let href = matched;
    while (href.length > 0) {
      const end = href.slice(-1);
      const trim =
        ".,;:!?".includes(end) ||
        (end === ")" && countCharacter(href, "(") < countCharacter(href, ")")) ||
        (end === "]" && countCharacter(href, "[") < countCharacter(href, "]")) ||
        (end === "}" && countCharacter(href, "{") < countCharacter(href, "}"));
      if (!trim) break;
      href = href.slice(0, -1);
    }
    if (href.length === 0) continue;
    if (index > last) {
      segments.push({ kind: "text", text: text.slice(last, index) });
    }
    segments.push({ kind: "link", text: href, href });
    last = index + href.length;
  }
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
}

export function isCodeLikeValue(text: string, key = ""): boolean {
  if (text.length === 0 || text.length > 2048 || text.includes("\n")) return false;
  if (key !== "") {
    const tokens = normalizeKey(key).split("_");
    if (tokens.some((token) => CODE_KEY_TOKENS[token] === true)) return true;
  }
  if (/^https?:\/\/[^\s]+$/i.test(text)) return true;
  if (/^(?:\/|\.{1,2}\/|~\/|[A-Za-z]:[\\/])/.test(text)) return true;
  if (/^[\w@.-]+(?:\/[\w.@-]+)+$/.test(text)) return true;
  if (/^[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,12}(?::\d+)?$/.test(text)) return true;
  if (/^[\w./-]+:\d+(?::\d+)?$/.test(text)) return true;
  if (/^[0-9a-f]{7,40}$/i.test(text)) return true;
  if (/^[a-z][a-z0-9-]*:[\w./-]+$/i.test(text)) return true;
  if (/^#\d+$/.test(text)) return true;
  return false;
}

export function isReportRecord(value: Schema.Json): value is Readonly<Record<string, Schema.Json>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function categoryText(value: Schema.Json): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : (JSON.stringify(value) ?? String(value));
  }
  return value === null ? "null" : (JSON.stringify(value) ?? String(value));
}

function isShortCategoryValue(value: Schema.Json | undefined): value is string | number | boolean {
  if (typeof value === "boolean" || typeof value === "number") return true;
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    value.length <= 80 &&
    !value.includes("\n") &&
    !/^https?:\/\//i.test(trimmed)
  );
}

function valueFromJson(
  value: Schema.Json | undefined,
  key: string,
  depth: number,
  categorical: boolean,
): ReportValue {
  if (value === undefined) return { kind: "missing" };
  if (value === null) return { kind: "null" };
  if (depth > REPORT_MAX_DEPTH) {
    const text = formatReportJson(value);
    return { kind: "json", text, long: isLongReportText(text) };
  }
  if (typeof value === "string") {
    if (categorical && isShortCategoryValue(value)) {
      return { kind: "category", text: value, tone: reportTone(value) };
    }
    if (isCodeLikeValue(value, key)) {
      return { kind: "code", text: value, long: isLongReportText(value) };
    }
    return { kind: "text", text: value, long: isLongReportText(value) };
  }
  if (typeof value === "number") {
    return {
      kind: "number",
      text: Number.isFinite(value) ? String(value) : (JSON.stringify(value) ?? String(value)),
    };
  }
  if (typeof value === "boolean") return { kind: "boolean", value };
  if (Array.isArray(value)) {
    const itemCategorical = categorical || isCategoryKey(key);
    return {
      kind: "array",
      items: value.map((item) => valueFromJson(item, key, depth + 1, itemCategorical)),
    };
  }
  const entries = Object.entries(value).map(([childKey, child]) => ({
    key: childKey,
    label: humanizeReportKey(childKey),
    value: valueFromJson(child, childKey, depth + 1, isCategoryKey(childKey)),
  }));
  return { kind: "object", entries };
}

export function reportFactsFromRecord(
  record: Readonly<Record<string, Schema.Json>>,
): readonly ReportFact[] {
  return Object.entries(record).map(([key, value]) => ({
    key,
    label: humanizeReportKey(key),
    value: valueFromJson(value, key, 0, isCategoryKey(key)),
  }));
}

function rowKeys(rows: readonly Readonly<Record<string, Schema.Json>>[]): readonly string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

export function similarRecordRows(
  value: Schema.Json,
): readonly Readonly<Record<string, Schema.Json>>[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows: Readonly<Record<string, Schema.Json>>[] = [];
  for (const item of value) {
    if (!isReportRecord(item)) return null;
    rows.push(item);
  }
  const keys = rowKeys(rows);
  if (keys.length === 0) return null;
  const threshold = Math.max(1, Math.ceil(rows.length / 2));
  const shared = keys.filter(
    (key) => rows.filter((row) => Object.hasOwn(row, key)).length >= threshold,
  );
  if (shared.length === 0) return null;
  const covered = rows.filter((row) => shared.some((key) => Object.hasOwn(row, key))).length;
  return covered / rows.length >= 0.75 ? rows : null;
}

function isCategoricalColumn(key: string, values: readonly (Schema.Json | undefined)[]): boolean {
  const present = values.filter(
    (value): value is Schema.Json => value !== undefined && value !== null,
  );
  if (present.length === 0) return false;
  if (
    !present.every(
      (value) =>
        typeof value === "string" || typeof value === "boolean" || typeof value === "number",
    )
  ) {
    return false;
  }
  if (
    present.some(
      (value) => typeof value === "string" && (value.length > 48 || value.includes("\n")),
    )
  ) {
    return false;
  }
  const distinct = new Set(present.map((value) => categoryText(value)));
  if (isCategoryKey(key)) return true;
  if (present.every((value) => typeof value === "boolean")) return distinct.size === 2;
  if (!present.every((value) => typeof value === "string")) return false;
  return (
    distinct.size >= 2 &&
    distinct.size < present.length &&
    distinct.size <= Math.max(2, Math.floor(present.length * 0.6)) &&
    present.every((value) => typeof value === "string" && value.length <= 32)
  );
}

function rowLabel(
  record: Readonly<Record<string, Schema.Json>>,
  columns: readonly ReportTableColumn[],
): string | null {
  const ordered = [
    ...columns.filter((column) => !column.categorical),
    ...columns.filter((column) => column.categorical),
  ];
  for (const column of ordered) {
    const value = record[column.key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      continue;
    }
    const text = String(value).trim();
    if (text !== "") return text.length > 80 ? `${text.slice(0, 80)}…` : text;
  }
  return null;
}

function buildReportTable(
  key: string,
  rows: readonly Readonly<Record<string, Schema.Json>>[],
): ReportTable {
  const allKeys = rowKeys(rows);
  const visibleKeys = allKeys.slice(0, REPORT_TABLE_MAX_COLUMNS);
  const columns: ReportTableColumn[] = visibleKeys.map((columnKey) => ({
    key: columnKey,
    label: humanizeReportKey(columnKey) || columnKey,
    categorical: isCategoricalColumn(
      columnKey,
      rows.map((row) => row[columnKey]),
    ),
  }));
  const tableRows: ReportTableRow[] = rows.map((record, index) => ({
    id: `row-${index}`,
    record,
    cells: columns.map((column) => {
      if (!Object.hasOwn(record, column.key)) return { kind: "missing" };
      const raw = record[column.key];
      return valueFromJson(raw, column.key, 0, column.categorical);
    }),
    label: rowLabel(record, columns),
  }));
  const facets: ReportTableFacet[] = [];
  for (const column of columns) {
    if (!column.categorical) continue;
    const counts = new Map<string, { readonly count: number; readonly tone: ReportTone }>();
    for (const row of rows) {
      if (!Object.hasOwn(row, column.key)) continue;
      const raw = row[column.key];
      if (raw === undefined || raw === null) continue;
      const value = categoryText(raw);
      if (!isShortCategoryValue(raw)) continue;
      const existing = counts.get(value);
      counts.set(value, { count: (existing?.count ?? 0) + 1, tone: reportTone(raw) });
    }
    if (counts.size < 2) continue;
    facets.push({
      key: column.key,
      label: column.label,
      total: rows.length,
      values: [...counts.entries()]
        .map(([value, info]) => ({ value, tone: info.tone, count: info.count }))
        .toSorted(
          (left, right) =>
            right.count - left.count ||
            left.value.localeCompare(right.value) ||
            left.tone.localeCompare(right.tone),
        ),
    });
  }
  return {
    key,
    title: humanizeReportKey(key),
    columns,
    rows: tableRows,
    facets,
  };
}

export function buildWorkflowReport(result: Schema.Json): WorkflowReportModel {
  const rawJson = formatReportJson(result);
  const base = {
    markdown: null,
    badges: [],
    facts: [],
    tables: [],
    rootValue: null,
    rawJson,
    empty: false,
  } satisfies WorkflowReportModel;
  if (result === null) return { ...base, empty: true };
  if (typeof result === "string") {
    const markdown = result.trim() === "" ? null : result;
    return { ...base, markdown, empty: markdown === null };
  }
  if (typeof result !== "object") {
    return { ...base, rootValue: valueFromJson(result, "", 0, false) };
  }
  if (Array.isArray(result)) {
    const rows = similarRecordRows(result);
    if (rows !== null) {
      const table = buildReportTable("items", rows);
      return { ...base, tables: [table] };
    }
    return { ...base, rootValue: valueFromJson(result, "", 0, false) };
  }
  const record = result as Readonly<Record<string, Schema.Json>>;
  const markdownKey = MARKDOWN_REPORT_KEYS.find((key) => typeof record[key] === "string");
  const markdownValue = markdownKey === undefined ? undefined : record[markdownKey];
  const markdown =
    typeof markdownValue === "string" && markdownValue.trim() !== "" ? markdownValue : null;
  const badges: ReportCategoryField[] = [];
  const facts: ReportFact[] = [];
  const tables: ReportTable[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (key === markdownKey) continue;
    const rows = similarRecordRows(value);
    if (rows !== null) {
      tables.push(buildReportTable(key, rows));
      continue;
    }
    if (isCategoryKey(key) && isShortCategoryValue(value)) {
      badges.push({
        key,
        label: humanizeReportKey(key),
        value: categoryText(value),
        tone: reportTone(value),
      });
      continue;
    }
    facts.push({
      key,
      label: humanizeReportKey(key),
      value: valueFromJson(value, key, 0, isCategoryKey(key)),
    });
  }
  return {
    ...base,
    markdown,
    badges,
    facts,
    tables,
    empty: markdown === null && badges.length === 0 && facts.length === 0 && tables.length === 0,
  };
}

export function filterReportRows(
  table: ReportTable,
  filters: Readonly<Record<string, string>>,
): readonly ReportTableRow[] {
  const active = Object.entries(filters).filter(([key, value]) => {
    const facet = table.facets.find((candidate) => candidate.key === key);
    return facet?.values.some((candidate) => candidate.value === value) ?? false;
  });
  if (active.length === 0) return table.rows;
  return table.rows.filter((row) =>
    active.every(([key, expected]) => {
      if (!Object.hasOwn(row.record, key)) return false;
      const raw = row.record[key];
      if (raw === undefined || raw === null) return false;
      return categoryText(raw) === expected;
    }),
  );
}
