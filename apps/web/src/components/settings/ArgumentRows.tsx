import { useTranslation } from "../../i18n";
import { PlusIcon, XIcon } from "lucide-react";
import { type ClipboardEvent, type ReactNode, useState } from "react";

import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** One command argument in a form's list. Its ID stays while the text or the order changes. */
interface ArgumentRow {
  readonly id: string;
  readonly value: string;
}

let created = 0;
const newArgumentRow = (value = ""): ArgumentRow => ({ id: `argument:${created++}`, value });

const LINE_BREAK = /\r\n|\r|\n/;

/** Whether an edit brought in lines. A saved argument can hold a line break of its own. */
const addsArgumentLines = (previous: string, next: string): boolean =>
  LINE_BREAK.test(next) && !LINE_BREAK.test(previous);

/**
 * Sets a row's text. Lines pasted into it become a row each, blank ones apart. Those are new rows,
 * so an input that keeps its own text is mounted again, and `focus` is the last of them.
 */
function editArgumentRow(
  rows: ReadonlyArray<ArgumentRow>,
  id: string,
  text: string,
): { readonly rows: ReadonlyArray<ArgumentRow>; readonly focus: string | null } {
  const edited = rows.find((row) => row.id === id);
  if (edited === undefined) return { rows, focus: null };
  if (!addsArgumentLines(edited.value, text)) {
    return { rows: rows.map((row) => (row.id === id ? { id, value: text } : row)), focus: null };
  }
  const lines = text.split(LINE_BREAK).filter((line) => line.trim().length > 0);
  const pasted = (lines.length > 0 ? lines : [""]).map((line) => newArgumentRow(line));
  return {
    rows: rows.flatMap((row) => (row.id === id ? pasted : [row])),
    focus: pasted.at(-1)?.id ?? null,
  };
}

/** Edits a command's arguments, one row each. The form around it places the parts. */
export function ArgumentRows({
  rows,
  onChange,
  commitOnBlur = false,
  readOnly = false,
  children,
}: {
  readonly rows: ReadonlyArray<ArgumentRow>;
  readonly onChange: (rows: ReadonlyArray<ArgumentRow>) => void;
  /** For a form that saves each change at once. */
  readonly commitOnBlur?: boolean;
  readonly readOnly?: boolean;
  readonly children: (parts: {
    readonly title: string;
    readonly description: string;
    readonly addButton: ReactNode;
    /** Null without arguments. */
    readonly list: ReactNode;
  }) => ReactNode;
}) {
  const { t } = useTranslation();
  const [addedId, setAddedId] = useState<string | null>(null);
  const edit = (id: string, text: string) => {
    const next = editArgumentRow(rows, id, text);
    if (next.focus !== null) setAddedId(next.focus);
    onChange(next.rows);
  };
  // A one-line input would run pasted lines together.
  const paste = (id: string, event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text/plain");
    // A single line copied with its line break stays in its row.
    if (!addsArgumentLines("", pasted.replace(/^[\r\n]+|[\r\n]+$/g, ""))) return;
    event.preventDefault();
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    const start = selectionStart ?? value.length;
    edit(id, value.slice(0, start) + pasted + value.slice(selectionEnd ?? start));
  };
  return children({
    title: t("Arguments"),
    description: t(
      "One per row, in order. Each is passed exactly as written, so leave out quotes.",
    ),
    addButton: (
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          const added = newArgumentRow();
          setAddedId(added.id);
          onChange([...rows, added]);
        }}
      >
        <PlusIcon />
        {t("Add argument")}
      </Button>
    ),
    list:
      rows.length === 0 ? null : (
        <div className="min-w-0 space-y-2">
          {rows.map((row, index) => {
            if (readOnly) {
              return (
                <code key={row.id} className="block min-w-0 truncate text-xs">
                  {row.value}
                </code>
              );
            }
            const input = {
              size: "sm",
              font: "mono",
              value: row.value,
              autoFocus: row.id === addedId,
              autoComplete: "off",
              spellCheck: false,
              "aria-label": t("Argument {number}", { number: index + 1 }),
              onPaste: (event: ClipboardEvent<HTMLInputElement>) => paste(row.id, event),
            } as const;
            return (
              <div
                key={row.id}
                className="flex min-w-0 items-center gap-1.5 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
              >
                {commitOnBlur ? (
                  <DraftInput {...input} onCommit={(text) => edit(row.id, text)} />
                ) : (
                  <Input {...input} onChange={(event) => edit(row.id, event.target.value)} />
                )}
                <SharedTooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost-destructive"
                      onClick={() => onChange(rows.filter(({ id }) => id !== row.id))}
                      aria-label={t("Remove argument {number}", { number: index + 1 })}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  }
                  label={t("Remove argument")}
                />
              </div>
            );
          })}
        </div>
      ),
  });
}
