import type * as Schema from "effect/Schema";
import { CheckIcon, ChevronRightIcon, CopyIcon } from "lucide-react";
import { Fragment, useId, useMemo, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  REPORT_COMPACT_TABLE_ROWS,
  REPORT_LONG_VALUE_CHARS,
  REPORT_LONG_VALUE_LINES,
  buildWorkflowReport,
  filterReportRows,
  isLongReportText,
  linkSegments,
  reportFactsFromRecord,
  type ReportFact,
  type ReportTable,
  type ReportTableRow,
  type ReportTone,
  type ReportValue,
} from "./workflowReport.logic";

export interface WorkflowReportProps {
  readonly result: Schema.Json;
  readonly compact?: boolean | undefined;
}

const TONE_BADGE: Record<ReportTone, "success" | "error" | "warning" | "info" | "outline"> = {
  success: "success",
  error: "error",
  warning: "warning",
  info: "info",
  neutral: "outline",
};

function reportValueKey(value: ReportValue): string {
  switch (value.kind) {
    case "text":
    case "code":
    case "json":
    case "number":
      return `${value.kind}:${value.text.length}:${value.text}`;
    case "boolean":
      return value.value ? "boolean:true" : "boolean:false";
    case "category":
      return `category:${value.tone}:${value.text.length}:${value.text}`;
    case "null":
    case "missing":
      return value.kind;
    case "array":
      return `array:${value.items
        .map((item) => {
          const key = reportValueKey(item);
          return `${key.length}:${key}`;
        })
        .join("")}`;
    case "object":
      return `object:${value.entries
        .map((entry) => {
          const key = reportValueKey(entry.value);
          return `${entry.key.length}:${entry.key}:${key.length}:${key}`;
        })
        .join("")}`;
  }
}

function keyedReportValues(items: readonly ReportValue[]): readonly {
  readonly key: string;
  readonly item: ReportValue;
  readonly position: number;
}[] {
  const seen = new Map<string, number>();
  let position = 0;
  return items.map((item) => {
    const base = reportValueKey(item);
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    position += 1;
    return {
      key: occurrence === 0 ? base : `${base}#${occurrence}`,
      item,
      position,
    };
  });
}

function RichText({
  text,
  code = false,
  links = true,
  className,
}: {
  readonly text: string;
  readonly code?: boolean | undefined;
  readonly links?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const { t: gt } = useTranslation();
  const segments = links ? linkSegments(text) : [{ kind: "text" as const, text }];
  const keyedSegments = segments.map((segment, index) => ({
    key: `${index}:${segment.kind}:${segment.href ?? ""}:${segment.text}`,
    segment,
  }));
  const content = keyedSegments.map(({ key, segment }) =>
    segment.kind === "link" && segment.href !== undefined ? (
      <a
        key={key}
        href={segment.href}
        target="_blank"
        rel="noreferrer noopener"
        dir="ltr"
        className="break-all underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background focus-visible:outline-none"
      >
        {segment.text}
        <span className="sr-only"> {gt("(opens in a new tab)")}</span>
      </a>
    ) : (
      <Fragment key={key}>{segment.text}</Fragment>
    ),
  );
  if (code) {
    return (
      <code dir="ltr" className={cn("font-mono text-xs break-all whitespace-pre-wrap", className)}>
        {content}
      </code>
    );
  }
  return (
    <span dir="auto" className={cn("break-words whitespace-pre-wrap", className)}>
      {content}
    </span>
  );
}

function LongText({
  text,
  code = false,
  compact = false,
}: {
  readonly text: string;
  readonly code?: boolean | undefined;
  readonly compact?: boolean | undefined;
}) {
  const { t: gt } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const long = isLongReportText(text);
  const limited = long
    ? text
        .split("\n")
        .slice(0, REPORT_LONG_VALUE_LINES)
        .join("\n")
        .slice(0, REPORT_LONG_VALUE_CHARS)
    : text;
  const collapsed = long && !expanded ? `${limited.trimEnd()}…` : text;
  const hiddenRest = long && !expanded ? text.slice(limited.length) : null;
  return (
    <span className="block min-w-0">
      <RichText
        text={collapsed}
        code={code}
        links={!long || expanded}
        className={compact ? "text-xs" : "text-sm"}
      />
      {hiddenRest === null ? null : <span className="sr-only">{hiddenRest}</span>}
      {long ? (
        <button
          type="button"
          aria-expanded={expanded}
          className="mt-1 block cursor-pointer rounded-sm text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background focus-visible:outline-none"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt("Show less") : gt("Show full value")}
        </button>
      ) : null}
    </span>
  );
}

function ChipValue({ value }: { readonly value: ReportValue }) {
  const { t: gt } = useTranslation();
  if (value.kind === "category") {
    return (
      <Badge variant={TONE_BADGE[value.tone]} size="sm" dir="auto">
        {value.text === "" ? gt("Empty") : value.text}
      </Badge>
    );
  }
  if (value.kind === "boolean") {
    return (
      <Badge variant={value.value ? "success" : "error"} size="sm">
        {value.value ? gt("Yes") : gt("No")}
      </Badge>
    );
  }
  if (value.kind === "number") {
    return (
      <Badge variant="outline" size="sm" dir="ltr">
        {value.text}
      </Badge>
    );
  }
  if (value.kind === "text") {
    return (
      <Badge variant="outline" size="sm" dir="auto" layout="label">
        <span className="min-w-0 truncate">{value.text}</span>
      </Badge>
    );
  }
  return null;
}

function ReportValueView({
  value,
  compact,
}: {
  readonly value: ReportValue;
  readonly compact: boolean;
}) {
  const { t: gt } = useTranslation();
  switch (value.kind) {
    case "text":
      return <LongText text={value.text} compact={compact} />;
    case "code":
    case "json":
      return <LongText text={value.text} code compact={compact} />;
    case "number":
      return (
        <span dir="ltr" className={cn("tabular-nums", compact ? "text-xs" : "text-sm")}>
          {value.text}
        </span>
      );
    case "boolean":
      return (
        <Badge variant={value.value ? "success" : "error"} size={compact ? "sm" : "default"}>
          {value.value ? gt("Yes") : gt("No")}
        </Badge>
      );
    case "null":
    case "missing":
      return (
        <span className="text-muted-foreground" aria-label={gt("No value")}>
          —
        </span>
      );
    case "category":
      return (
        <Badge variant={TONE_BADGE[value.tone]} size={compact ? "sm" : "default"} dir="auto">
          {value.text === "" ? gt("Empty") : value.text}
        </Badge>
      );
    case "array":
      return <ReportArrayValue items={value.items} compact={compact} />;
    case "object":
      return <ReportObjectValue entries={value.entries} compact={compact} />;
  }
}

function ReportArrayValue({
  items,
  compact,
}: {
  readonly items: readonly ReportValue[];
  readonly compact: boolean;
}) {
  const { t: gt } = useTranslation();
  const [open, setOpen] = useState(items.length <= 3);
  const id = useId();
  const keyedItems = useMemo(() => keyedReportValues(items), [items]);
  if (items.length === 0) {
    return <span className="text-muted-foreground">{gt("Empty")}</span>;
  }
  const chipsOnly = items.every(
    (item) =>
      item.kind === "category" ||
      item.kind === "boolean" ||
      item.kind === "number" ||
      (item.kind === "text" && !item.long && !item.text.includes("\n") && item.text.length <= 48),
  );
  if (chipsOnly) {
    return (
      <div className="flex flex-wrap gap-1">
        {keyedItems.map(({ key, item }) => (
          <ChipValue key={key} value={item} />
        ))}
      </div>
    );
  }
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background focus-visible:outline-none"
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
        />
        {items.length === 1 ? gt("1 item") : gt("{count} items", { count: items.length })}
      </button>
      {open ? (
        <ol id={id} className="mt-1.5 space-y-1.5 ps-4">
          {keyedItems.map(({ key, item, position }) => (
            <li key={key} className="flex min-w-0 gap-2">
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {position}.
              </span>
              <div className="min-w-0 flex-1">
                <ReportValueView value={item} compact={compact} />
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function ReportObjectValue({
  entries,
  compact,
}: {
  readonly entries: readonly ReportFact[];
  readonly compact: boolean;
}) {
  const { t: gt } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  if (entries.length === 0) {
    return <span className="text-muted-foreground">{gt("Empty")}</span>;
  }
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background focus-visible:outline-none"
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
        />
        {entries.length === 1 ? gt("1 field") : gt("{count} fields", { count: entries.length })}
      </button>
      {open ? (
        <div id={id} className="mt-2 rounded-md border border-border/70 bg-muted/20 p-2.5">
          <FactRows entries={entries} compact={compact} />
        </div>
      ) : null}
    </div>
  );
}

function FactRows({
  entries,
  compact,
}: {
  readonly entries: readonly ReportFact[];
  readonly compact: boolean;
}) {
  if (entries.length === 0) return null;
  return (
    <dl
      className={cn(
        "grid min-w-0 grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]",
        compact ? "text-xs" : "text-sm",
      )}
    >
      {entries.map((entry) => (
        <div key={entry.key} className="contents">
          <dt className="min-w-0 break-words text-muted-foreground">{entry.label}</dt>
          <dd className="min-w-0">
            <ReportValueView value={entry.value} compact={compact} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CellPreview({
  value,
  compact,
}: {
  readonly value: ReportValue;
  readonly compact: boolean;
}) {
  const { t: gt } = useTranslation();
  switch (value.kind) {
    case "text":
    case "code":
    case "json": {
      const text = value.text.length > 96 ? `${value.text.slice(0, 96).trimEnd()}…` : value.text;
      return (
        <span
          dir="auto"
          title={value.text.length > 96 ? value.text : undefined}
          className={cn(
            "block",
            compact ? "text-xs" : "text-sm",
            value.kind === "text" ? "break-words" : "font-mono break-all",
          )}
        >
          {text === "" ? <span className="text-muted-foreground">—</span> : text}
        </span>
      );
    }
    case "number":
      return (
        <span dir="ltr" className="tabular-nums">
          {value.text}
        </span>
      );
    case "boolean":
      return (
        <Badge variant={value.value ? "success" : "error"} size="sm">
          {value.value ? gt("Yes") : gt("No")}
        </Badge>
      );
    case "null":
    case "missing":
      return (
        <span className="text-muted-foreground" aria-label={gt("No value")}>
          —
        </span>
      );
    case "category":
      return (
        <Badge variant={TONE_BADGE[value.tone]} size="sm" dir="auto">
          {value.text === "" ? gt("Empty") : value.text}
        </Badge>
      );
    case "array":
      return (
        <span className="text-muted-foreground">
          {value.items.length === 1
            ? gt("1 item")
            : gt("{count} items", { count: value.items.length })}
        </span>
      );
    case "object":
      return (
        <span className="text-muted-foreground">
          {value.entries.length === 1
            ? gt("1 field")
            : gt("{count} fields", { count: value.entries.length })}
        </span>
      );
  }
}

function FilterChip({
  label,
  count,
  selected,
  tone,
  onClick,
}: {
  readonly label: string;
  readonly count: number;
  readonly selected: boolean;
  readonly tone?: ReportTone | undefined;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background focus-visible:outline-none",
        selected
          ? "border-primary bg-accent text-foreground"
          : "border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground",
      )}
      onClick={onClick}
    >
      {tone === undefined ? (
        <span dir="auto">{label}</span>
      ) : (
        <Badge variant={TONE_BADGE[tone]} size="sm" dir="auto">
          {label}
        </Badge>
      )}
      <span className="tabular-nums text-muted-foreground">{count}</span>
    </button>
  );
}

function ReportRowDetails({
  row,
  compact,
}: {
  readonly row: ReportTableRow;
  readonly compact: boolean;
}) {
  const { t: gt } = useTranslation();
  const entries = useMemo(() => reportFactsFromRecord(row.record), [row.record]);
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{gt("Row details")}</p>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">{gt("Empty")}</p>
      ) : (
        <FactRows entries={entries} compact={compact} />
      )}
    </div>
  );
}

function ReportTableSection({
  table,
  compact,
}: {
  readonly table: ReportTable;
  readonly compact: boolean;
}) {
  const { t: gt } = useTranslation();
  const idBase = useId();
  const [filters, setFilters] = useState<Readonly<Record<string, string>>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [showAll, setShowAll] = useState(!compact);
  const activeFilters = useMemo(() => {
    const active: Record<string, string> = {};
    for (const [key, value] of Object.entries(filters)) {
      const facet = table.facets.find((candidate) => candidate.key === key);
      if (facet?.values.some((candidate) => candidate.value === value)) active[key] = value;
    }
    return active;
  }, [filters, table.facets]);
  const rows = useMemo(() => filterReportRows(table, activeFilters), [table, activeFilters]);
  const activeCount = Object.keys(activeFilters).length;
  const visibleRows = compact && !showAll ? rows.slice(0, REPORT_COMPACT_TABLE_ROWS) : rows;
  const title = table.title === "" ? gt("Results") : gt(table.title);
  const toggleRow = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleFilter = (key: string, value: string) => {
    setFilters((current) => {
      const next = { ...current };
      if (next[key] === value) delete next[key];
      else next[key] = value;
      return next;
    });
  };
  const clearFilter = (key: string) => {
    setFilters((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };
  if (table.columns.length === 0) return null;
  return (
    <section aria-label={title} className={cn("min-w-0", compact ? "space-y-1.5" : "space-y-2")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </h4>
        <div className="flex flex-wrap items-center gap-2">
          {activeCount > 0 ? (
            <span role="status" className="text-xs text-muted-foreground">
              {gt("Showing {shown} of {total}", { shown: rows.length, total: table.rows.length })}
            </span>
          ) : null}
          {activeCount > 0 ? (
            <Button size="xs" variant="ghost-muted" onClick={() => setFilters({})}>
              {gt("Clear filters")}
            </Button>
          ) : null}
        </div>
      </div>

      {table.facets.length === 0 ? null : (
        <div className={cn("flex flex-col gap-1.5", compact && "gap-1")}>
          {table.facets.map((facet) => (
            <div
              key={facet.key}
              role="group"
              aria-label={gt("Filter by {column}", { column: facet.label })}
              className="flex flex-wrap items-center gap-1.5"
            >
              <span className="text-xs font-medium text-muted-foreground">{facet.label}</span>
              <FilterChip
                label={gt("All")}
                count={facet.total}
                selected={activeFilters[facet.key] === undefined}
                onClick={() => clearFilter(facet.key)}
              />
              {facet.values.map((item) => (
                <FilterChip
                  key={item.value}
                  label={item.value === "" ? gt("Empty") : item.value}
                  count={item.count}
                  tone={item.tone}
                  selected={activeFilters[facet.key] === item.value}
                  onClick={() => toggleFilter(facet.key, item.value)}
                />
              ))}
            </div>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          {gt("No rows match these filters.")}
        </p>
      ) : (
        <div className="relative w-full overflow-x-auto">
          <table aria-label={title} className="block w-full caption-bottom text-xs sm:table">
            <thead className="hidden sm:table-header-group">
              <tr className="border-b">
                {table.columns.map((column) => (
                  <th
                    key={column.key}
                    scope="col"
                    className="h-8 px-2 text-left align-middle text-[11px] font-medium tracking-wide whitespace-nowrap text-muted-foreground uppercase"
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="block sm:table-row-group">
              {visibleRows.map((row, rowIndex) => {
                const open = expanded.has(row.id);
                const detailId = `${idBase}-${row.id}`;
                const rowName = row.label ?? gt("Row {number}", { number: rowIndex + 1 });
                const firstCell = row.cells[0] ?? { kind: "missing" as const };
                return (
                  <Fragment key={row.id}>
                    <tr
                      className={cn(
                        "block cursor-pointer space-y-1.5 border-b p-3 align-top transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted sm:table-row sm:space-y-0 sm:p-0",
                        open && "bg-muted/30",
                      )}
                      onClick={(event) => {
                        if (
                          event.target instanceof Element &&
                          event.target.closest("button, a, input, select, textarea") !== null
                        ) {
                          return;
                        }
                        toggleRow(row.id);
                      }}
                    >
                      {table.columns.map((column, columnIndex) => (
                        <td
                          key={column.key}
                          className="block p-0 align-top whitespace-normal sm:table-cell sm:p-2"
                        >
                          <span className="mb-0.5 block text-[11px] font-medium text-muted-foreground sm:hidden">
                            {column.label}
                          </span>
                          {columnIndex === 0 ? (
                            <button
                              type="button"
                              aria-expanded={open}
                              aria-controls={detailId}
                              aria-label={
                                open
                                  ? gt("Hide details for {row}", { row: rowName })
                                  : gt("Show details for {row}", { row: rowName })
                              }
                              className="flex w-full min-w-0 cursor-pointer items-start gap-1.5 rounded-sm text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleRow(row.id);
                              }}
                            >
                              <ChevronRightIcon
                                aria-hidden
                                className={cn(
                                  "mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform",
                                  open && "rotate-90",
                                )}
                              />
                              <span className="min-w-0 flex-1">
                                <CellPreview value={firstCell} compact={compact} />
                              </span>
                            </button>
                          ) : (
                            <CellPreview
                              value={row.cells[columnIndex] ?? { kind: "missing" as const }}
                              compact={compact}
                            />
                          )}
                        </td>
                      ))}
                    </tr>
                    {open ? (
                      <tr className="block border-b bg-muted/20 transition-colors hover:bg-muted/20 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted sm:table-row">
                        <td
                          colSpan={table.columns.length}
                          id={detailId}
                          className="block p-2 align-top whitespace-normal sm:table-cell sm:p-3"
                        >
                          <ReportRowDetails row={row} compact={compact} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {compact && rows.length > REPORT_COMPACT_TABLE_ROWS ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setShowAll(!showAll)}>
          {showAll ? gt("Show fewer") : gt("Show all {count} rows", { count: rows.length })}
        </Button>
      ) : null}
    </section>
  );
}

export function WorkflowReport({ result, compact = false }: WorkflowReportProps) {
  const { t: gt } = useTranslation();
  const model = useMemo(() => buildWorkflowReport(result), [result]);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: "workflow result",
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt("Could not copy workflow result"),
        description: error instanceof Error ? error.message : gt("An error occurred."),
      });
    },
  });
  return (
    <div data-slot="workflow-report" className={cn("min-w-0", compact ? "space-y-2" : "space-y-4")}>
      <div className={cn("flex flex-wrap items-center gap-1.5", compact && "gap-1")}>
        {model.badges.map((badge) => (
          <span key={badge.key} className="inline-flex min-w-0 items-center gap-1 text-xs">
            <span className="text-muted-foreground">{gt(badge.label)}</span>
            <Badge variant={TONE_BADGE[badge.tone]} size={compact ? "sm" : "default"} dir="auto">
              {badge.value === "" ? gt("Empty") : badge.value}
            </Badge>
          </span>
        ))}
        <div className="ms-auto">
          <Button
            size={compact ? "icon-micro" : "xs"}
            variant="ghost-muted"
            aria-label={isCopied ? gt("Copied JSON") : gt("Copy JSON")}
            onClick={() => copyToClipboard(model.rawJson, undefined)}
          >
            {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {compact ? null : <span>{isCopied ? gt("Copied") : gt("Copy JSON")}</span>}
          </Button>
        </div>
      </div>

      {model.markdown === null ? null : (
        <div className="min-w-0">
          <ChatMarkdown
            text={model.markdown}
            cwd={undefined}
            parseRawHtml={false}
            headingLevelOffset={compact ? 2 : 1}
            className="text-sm"
          />
        </div>
      )}

      {model.rootValue === null ? null : (
        <div className={cn("min-w-0", compact ? "text-xs" : "text-sm")}>
          <ReportValueView value={model.rootValue} compact={compact} />
        </div>
      )}

      {model.facts.length === 0 ? null : <FactRows entries={model.facts} compact={compact} />}

      {model.tables.map((table) => (
        <ReportTableSection
          key={`${table.key}-${compact ? "compact" : "full"}`}
          table={table}
          compact={compact}
        />
      ))}

      {model.empty ? (
        <p className="text-xs text-muted-foreground">{gt("No result details.")}</p>
      ) : null}
    </div>
  );
}
