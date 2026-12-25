export interface Handoff {
  ask: string | undefined;
  task: string | undefined;
  goal: string | undefined;
  progress: string;
  now: string;
  next: string;
  before: string;
  body: string;
}
const fields = ["ask", "task", "wanted", "for you", "now", "next"] as const;
type Field = (typeof fields)[number];
const candidateStart = /^ {0,3}(?:[-*] +)?(\*\*)?(ask|task)(?:\1[ \t]*[:：]|[ \t]*[:：]\1)/i;
const quoteInterrupt =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}[^`]*$|~{3,}|[-+*][ \t]|\d{1,9}[.)][ \t]|[-*_](?:[ \t]*[-*_]){2,}[ \t]*$)/;
const labels =
  /(?:^|\s)(?:[-*–—•|][ \t]+)?(\*\*)?(ask|task|wanted|for you|now|next)(?:\1[ \t]*[:：]|[ \t]*[:：]\1)/gi;

function quotedHasParagraph(line: string, indent: number): boolean {
  const rest = line.slice(indent);
  const prefix = /^(?:> {0,3})+(?![ \t>])/.exec(rest);
  const content = prefix ? rest.slice(prefix[0].length) : "";
  return (
    !!content &&
    !/^(?:`{3,}[^`]*|~{3,}|#{1,6}(?:[ \t]|$)|[-*_](?:[ \t]*[-*_]){2,}[ \t]*$)/.test(content)
  );
}

export function parseHandoff(text: string): Handoff | null {
  if (!/^ {0,3}(?:[-*] +)?(?:\*\*)?(?:ask|task)/im.test(text)) return null;
  let fence: { char: string; length: number } | null = null;
  let quote = false;
  let before = -1;
  let field: Field | null = null;
  let fieldEnd = 0;
  let values: Partial<Record<Field, string>> = {};
  for (let lineStart = 0; lineStart < text.length;) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd - (text.charCodeAt(lineEnd - 1) === 13 ? 1 : 0));
    let indent = 0;
    while (line[indent] === " ") indent++;
    const indented = line[indent] === "\t" || indent >= 4;
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) fence = null;
    } else if (/^[ \t]*$/.test(line)) {
      quote = false;
    } else if (!indented && line[indent] === ">") {
      quote = quotedHasParagraph(line, indent);
      field = null;
    } else if (quote && !quoteInterrupt.test(line)) {
      field = null;
    } else {
      quote = false;
      const block = indented || /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line);
      const open = block ? null : /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (block || (open && (open[1]![0] === "~" || line.indexOf("`", open[0].length) === -1))) {
        if (open) fence = { char: open[1]![0]!, length: open[1]!.length };
        field = null;
      } else {
        const start = candidateStart.exec(line);
        const startField = start ? (start[2]!.toLowerCase() as "ask" | "task") : null;
        const startEnd = lineStart + (start?.[0].length ?? 0);
        let restart = startField === "task" && field === "ask";
        if (startField && !restart) {
          before = lineStart;
          field = startField;
          fieldEnd = startEnd;
          values = {};
        }
        if (field) {
          labels.lastIndex = 0;
          for (let match = labels.exec(line); match; match = labels.exec(line)) {
            const index = lineStart + match.index;
            if (index < fieldEnd) continue;
            const nextField = match[2]!.toLowerCase() as Field;
            const value = text.slice(fieldEnd, index).trim();
            if (
              fields.indexOf(nextField) <= fields.indexOf(field) ||
              !value ||
              /^(?:```|~~~|#{1,6} )/m.test(value)
            ) {
              if (restart) {
                before = lineStart;
                field = "task";
                fieldEnd = startEnd;
                values = {};
                restart = false;
                continue;
              }
              field = null;
              break;
            }
            restart = false;
            values[field] = value;
            fieldEnd = lineStart + match.index + match[0].length;
            if (nextField === "next") {
              const next = text.slice(fieldEnd, lineEnd).trim();
              const progress = values["for you"] ?? values.task;
              if (!progress || !values.now || !next) {
                field = null;
                break;
              }
              return {
                ask: values.ask,
                task: values["for you"] ? values.task : undefined,
                goal: values.wanted,
                progress,
                now: values.now,
                next,
                before: text.slice(0, before),
                body: text.slice(lineEnd + 1),
              };
            }
            field = nextField;
          }
        }
      }
    }
    lineStart = newline === -1 ? text.length : newline + 1;
  }
  return null;
}
