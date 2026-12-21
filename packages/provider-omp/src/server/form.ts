import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import { decodeHTML, decodeHTMLAttribute } from "entities/decode";

interface FormElement {
  readonly tag: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: Array<FormElement | string>;
}

interface ChoiceOption {
  readonly value: string;
  label: string;
  readonly checked: boolean;
  readonly disabled: boolean;
}

type FormField =
  | {
      readonly kind: "choice";
      readonly name: string;
      readonly multi: boolean;
      readonly select: boolean;
      required: boolean;
      readonly options: ChoiceOption[];
      readonly legend: string;
      context: string[];
      label: string;
    }
  | {
      readonly kind: "text";
      readonly freeText: boolean;
      readonly name: string;
      readonly value: string;
      readonly legend: string;
      readonly context: string[];
      readonly label: string;
      readonly placeholder: string;
      readonly hint: string;
    }
  | {
      readonly kind: "card";
      readonly name: string;
      readonly yes: string;
      readonly no: string;
      readonly legend: string;
      readonly context: string[];
      readonly label: string;
    };

export interface OmpFormQuestion {
  readonly id: string;
  readonly ompFormField?: "card" | "choice" | "text" | "input";
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly description: string }>;
  readonly multiSelect: boolean;
  readonly allowCustomAnswer?: boolean;
  readonly initialAnswer?: string;
  readonly initialSelections?: ReadonlyArray<string>;
  readonly required?: boolean;
}

export interface OmpForm {
  readonly fields: ReadonlyArray<FormField>;
  readonly questions: ReadonlyArray<OmpFormQuestion>;
}

const SUBMIT_QUESTION_ID = "cox-omp-form-submit";

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);
const SKIPPED = new Set([
  "button",
  "head",
  "iframe",
  "link",
  "meta",
  "noscript",
  "script",
  "style",
  "template",
  "title",
]);
const CLOSES_PARAGRAPH = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "booldeck",
  "card",
  "details",
  "div",
  "dl",
  "fieldset",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
]);
const BLOCK = new Set([
  ...CLOSES_PARAGRAPH,
  "caption",
  "dd",
  "dt",
  "figcaption",
  "legend",
  "li",
  "summary",
  "tr",
]);
const IGNORED_INPUTS = new Set(["button", "file", "hidden", "image", "reset", "submit"]);

function parseHtml(html: string): FormElement {
  const root: FormElement = { tag: "#root", attributes: new Map(), children: [] };
  const stack: FormElement[] = [root];
  const current = () => stack[stack.length - 1]!;
  const close = (tag: string) => {
    const index = stack.findLastIndex((element) => element.tag === tag);
    if (index > 0) stack.length = index;
  };
  const tagPattern = /<\/?([A-Za-z][A-Za-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
  const attributePattern = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let index = 0;
  while (index < html.length) {
    const next = html.indexOf("<", index);
    if (next < 0) {
      current().children.push(decodeHTML(html.slice(index)));
      break;
    }
    if (next > index) current().children.push(decodeHTML(html.slice(index, next)));
    if (html.startsWith("<!--", next)) {
      const end = html.indexOf("-->", next + 4);
      index = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[next + 1] === "!" || html[next + 1] === "?") {
      const end = html.indexOf(">", next);
      index = end < 0 ? html.length : end + 1;
      continue;
    }
    tagPattern.lastIndex = next;
    const match = tagPattern.exec(html);
    if (match === null) {
      current().children.push("<");
      index = next + 1;
      continue;
    }
    index = tagPattern.lastIndex;
    const tag = match[1]!.toLowerCase();
    if (match[0][1] === "/") {
      close(tag);
      continue;
    }
    const attributes = new Map<string, string>();
    for (const attribute of (match[2] ?? "").matchAll(attributePattern)) {
      const name = attribute[1]!.toLowerCase();
      if (!attributes.has(name))
        attributes.set(
          name,
          decodeHTMLAttribute(attribute[2] ?? attribute[3] ?? attribute[4] ?? ""),
        );
    }
    if (CLOSES_PARAGRAPH.has(tag) && stack.some((element) => element.tag === "p")) close("p");
    if (tag === "li" || tag === "option" || tag === "tr" || tag === "td" || tag === "th") {
      const scope = tag === "li" ? ["ul", "ol"] : tag === "option" ? ["select"] : ["table"];
      const boundary = stack.findLastIndex((element) => scope.includes(element.tag));
      const siblings = tag === "td" || tag === "th" ? ["td", "th"] : [tag];
      const open = stack.findLastIndex((element) => siblings.includes(element.tag));
      if (open > boundary && open > 0) stack.length = open;
    }
    const element: FormElement = { tag, attributes, children: [] };
    current().children.push(element);
    if (RAW_TEXT.has(tag)) {
      const end = html.toLowerCase().indexOf(`</${tag}`, index);
      const text = html.slice(index, end < 0 ? html.length : end);
      element.children.push(tag === "textarea" ? decodeHTML(text) : text);
      const closing = end < 0 ? -1 : html.indexOf(">", end);
      index = closing < 0 ? html.length : closing + 1;
      continue;
    }
    if (!VOID.has(tag) && !match[0].endsWith("/>")) stack.push(element);
  }
  return root;
}

function find(element: FormElement, tag: string): FormElement | undefined {
  for (const child of element.children) {
    if (typeof child === "string") continue;
    if (child.tag === tag) return child;
    const nested = find(child, tag);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function imageMarkdown(element: FormElement): string {
  const src = element.attributes.get("src")?.trim() ?? "";
  const alt = collapse(element.attributes.get("alt") ?? "");
  if (!/^(?:https?:\/\/|data:)/i.test(src)) return element.attributes.get("alt") ?? "";
  const escapedAlt = alt.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
  return `![${escapedAlt}](<${src}>)`;
}

function textOf(
  element: FormElement | string,
  skipControls = false,
  markdownImages = false,
): string {
  if (typeof element === "string") return element;
  if (SKIPPED.has(element.tag)) return "";
  if (skipControls && ["input", "select", "textarea"].includes(element.tag)) return "";
  if (element.tag === "br") return "\n";
  if (element.tag === "img") {
    return markdownImages ? imageMarkdown(element) : (element.attributes.get("alt") ?? "");
  }
  const text = element.children
    .map((child) => textOf(child, skipControls, markdownImages))
    .join("");
  return BLOCK.has(element.tag) ? `\n${text}\n` : text;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function markdownOf(element: FormElement): string {
  switch (element.tag) {
    case "pre": {
      const language = element.attributes.get("class")?.split(/\s+/).includes("mermaid")
        ? "mermaid"
        : "";
      const source = textOf(element).replace(/^\n+|\n+$/g, "");
      let size = 3;
      for (const match of source.matchAll(/`{3,}/g)) size = Math.max(size, match[0].length + 1);
      const fence = "`".repeat(size);
      return `${fence}${language}\n${source}\n${fence}`;
    }
    case "svg": {
      const title = find(element, "title");
      return collapse(element.attributes.get("aria-label") ?? title?.children.join("") ?? "");
    }
    case "ul":
    case "ol":
      return element.children
        .filter((child): child is FormElement => typeof child !== "string" && child.tag === "li")
        .map(
          (item, position) =>
            `${element.tag === "ol" ? `${position + 1}.` : "-"} ${collapse(textOf(item, false, true))}`,
        )
        .join("\n");
    case "table": {
      const rows: string[][] = [];
      const visit = (node: FormElement) => {
        for (const child of node.children) {
          if (typeof child === "string") continue;
          if (child.tag === "tr")
            rows.push(
              child.children
                .filter(
                  (cell): cell is FormElement =>
                    typeof cell !== "string" && (cell.tag === "td" || cell.tag === "th"),
                )
                .map((cell) => collapse(textOf(cell, false, true)).replaceAll("|", "\\|")),
            );
          else visit(child);
        }
      };
      visit(element);
      const width = Math.max(0, ...rows.map((row) => row.length));
      if (width === 0) return "";
      const line = (row: ReadonlyArray<string>) =>
        `| ${Array.from({ length: width }, (_, cell) => row[cell] ?? "").join(" | ")} |`;
      return [line(rows[0]!), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join(
        "\n",
      );
    }
    case "img":
      return imageMarkdown(element);
    default:
      return textOf(element, false, true)
        .split(/\n+/)
        .map(collapse)
        .filter((line) => line.length > 0)
        .join("\n");
  }
}

function containsControl(element: FormElement): boolean {
  if (element.tag === "pre" || element.tag === "svg") return false;
  return element.children.some(
    (child) =>
      typeof child !== "string" &&
      (["input", "select", "textarea", "booldeck", "card"].includes(child.tag) ||
        containsControl(child)),
  );
}

function sideLabel(element: FormElement, name: "yes" | "no"): string | undefined {
  const value = collapse(element.attributes.get(name) ?? "");
  return value.length > 0 ? value : undefined;
}

class FormBuilder {
  readonly fields: FormField[] = [];
  text: string[] = [];
  private readonly groups = new Map<string, Extract<FormField, { kind: "choice" }>>();
  private readonly names = new Set<string>();
  private readonly labelFor = new Map<string, string>();
  private context: string[] = [];
  private legend = "";

  private readonly root: FormElement;

  constructor(root: FormElement) {
    this.root = root;
    const visit = (element: FormElement) => {
      for (const child of element.children) {
        if (typeof child === "string") continue;
        const target = child.attributes.get("for");
        if (child.tag === "label" && target !== undefined && !this.labelFor.has(target))
          this.labelFor.set(target, collapse(textOf(child, true)));
        visit(child);
      }
    };
    visit(root);
  }

  build(): ReadonlyArray<FormField> {
    this.walk(this.root);
    const trailing = this.takeContext();
    const last = this.fields.at(-1);
    if (last !== undefined) last.context.push(...trailing);
    else this.text = trailing;
    return this.fields;
  }

  private takeContext(): string[] {
    const context = this.context.filter((block) => block.trim().length > 0);
    this.context = [];
    return context;
  }

  private addText(text: string) {
    const value = text
      .split(/\n+/)
      .map(collapse)
      .filter((line) => line.length > 0)
      .join("\n");
    if (value.length > 0) this.context.push(value);
  }

  private walk(element: FormElement) {
    let inline = "";
    const flush = () => {
      this.addText(inline);
      inline = "";
    };
    for (const child of element.children) {
      if (typeof child === "string") {
        inline += child;
        continue;
      }
      if (SKIPPED.has(child.tag)) continue;
      if (child.tag === "label" && child.attributes.has("for") && !containsControl(child)) continue;
      if (
        ["input", "select", "textarea", "label", "fieldset", "booldeck", "legend", "svg"].includes(
          child.tag,
        ) ||
        BLOCK.has(child.tag) ||
        containsControl(child)
      ) {
        flush();
        this.element(child);
        continue;
      }
      inline += textOf(child, false, true);
    }
    flush();
  }

  private element(element: FormElement) {
    switch (element.tag) {
      case "input":
      case "select":
      case "textarea":
        this.control(element, undefined);
        return;
      case "label": {
        const controls: FormElement[] = [];
        const collect = (node: FormElement) => {
          for (const child of node.children) {
            if (typeof child === "string") continue;
            if (["input", "select", "textarea"].includes(child.tag)) controls.push(child);
            else collect(child);
          }
        };
        collect(element);
        if (controls.length === 0) {
          this.addText(textOf(element));
          return;
        }
        const label = collapse(textOf(element, true));
        for (const control of controls) this.control(control, label);
        return;
      }
      case "legend":
        this.legend = collapse(textOf(element));
        return;
      case "fieldset": {
        const outer = this.legend;
        const legend = element.children.find(
          (child): child is FormElement => typeof child !== "string" && child.tag === "legend",
        );
        this.legend = legend === undefined ? outer : collapse(textOf(legend));
        this.walk({
          ...element,
          children: element.children.filter((child) => child !== legend),
        });
        this.legend = outer;
        return;
      }
      case "booldeck":
        this.deck(element);
        return;
      case "pre":
      case "svg":
        this.context.push(markdownOf(element));
        return;
      case "ul":
      case "ol":
      case "table":
        if (!containsControl(element)) {
          this.context.push(markdownOf(element));
          return;
        }
        this.walk(element);
        return;
      default:
        if (!containsControl(element)) {
          this.addText(markdownOf(element));
          return;
        }
        this.walk(element);
    }
  }

  private deck(deck: FormElement) {
    const yes = sideLabel(deck, "yes") ?? "Yes";
    const no = sideLabel(deck, "no") ?? "No";
    const cards: FormElement[] = [];
    const collect = (node: FormElement) => {
      for (const child of node.children) {
        if (typeof child === "string") continue;
        if (child.tag === "card") cards.push(child);
        else collect(child);
      }
    };
    collect(deck);
    for (const card of cards) {
      const name = card.attributes.get("name") ?? "";
      if (name.length === 0 || this.names.has(name)) continue;
      this.names.add(name);
      const text = card.children
        .map((child) => (typeof child === "string" ? collapse(child) : markdownOf(child)))
        .filter((block) => block.length > 0);
      const yesLabel = sideLabel(card, "yes") ?? yes;
      const noLabel = sideLabel(card, "no") ?? no;
      this.fields.push({
        kind: "card",
        name,
        yes: yesLabel,
        no: noLabel === yesLabel ? `${noLabel} (no)` : noLabel,
        legend: this.legend,
        context: [...this.takeContext(), ...text],
        label: "",
      });
    }
  }

  private control(control: FormElement, wrappingLabel: string | undefined) {
    const name = control.attributes.get("name") ?? "";
    const type = (control.attributes.get("type") ?? "text").toLowerCase();
    if (name.length === 0) return;
    if (control.tag === "input" && IGNORED_INPUTS.has(type)) return;
    const id = control.attributes.get("id");
    const required = control.attributes.has("required");
    const label =
      wrappingLabel ||
      (id === undefined ? undefined : this.labelFor.get(id)) ||
      collapse(control.attributes.get("aria-label") ?? control.attributes.get("title") ?? "");
    if (control.tag === "input" && (type === "radio" || type === "checkbox")) {
      const key = `${type}\0${name}`;
      const option = {
        value: control.attributes.get("value") ?? "on",
        label: label || control.attributes.get("value") || name,
        checked: control.attributes.has("checked"),
        disabled: control.attributes.has("disabled"),
      };
      const group = this.groups.get(key);
      if (group !== undefined) {
        group.options.push(option);
        group.required ||= required;
        if (group === this.fields.at(-1) && this.context.length > 0)
          group.context.push(...this.takeContext());
        return;
      }
      if (this.names.has(name)) return;
      this.names.add(name);
      const field: FormField = {
        kind: "choice",
        name,
        multi: type === "checkbox",
        select: false,
        required,
        options: [option],
        legend: this.legend,
        context: this.takeContext(),
        label: "",
      };
      this.groups.set(key, field);
      this.fields.push(field);
      return;
    }
    if (this.names.has(name)) return;
    this.names.add(name);
    if (control.tag === "select") {
      const options: ChoiceOption[] = [];
      const collect = (node: FormElement) => {
        for (const child of node.children) {
          if (typeof child === "string") continue;
          if (child.tag === "option") {
            const text = collapse(textOf(child));
            options.push({
              value: child.attributes.get("value") ?? text,
              label: text || child.attributes.get("value") || "Empty value",
              checked: child.attributes.has("selected"),
              disabled: child.attributes.has("disabled"),
            });
          } else collect(child);
        }
      };
      collect(control);
      this.fields.push({
        kind: "choice",
        name,
        multi: control.attributes.has("multiple"),
        select: true,
        required,
        options,
        legend: this.legend,
        context: this.takeContext(),
        label,
      });
      return;
    }
    const inputType = control.tag === "textarea" ? "textarea" : type;
    const constraints: string[] = required ? ["required"] : [];
    if (inputType !== "text" && inputType !== "textarea") constraints.push(inputType);
    for (const [attribute, label] of [
      ["min", "min"],
      ["max", "max"],
      ["step", "step"],
      ["pattern", "pattern"],
      ["minlength", "min length"],
      ["maxlength", "max length"],
    ] as const) {
      const value = control.attributes.get(attribute)?.trim();
      if (value !== undefined && value.length > 0) constraints.push(`${label} ${value}`);
    }
    this.fields.push({
      kind: "text",
      freeText: inputType === "text" || inputType === "textarea",
      name,
      value:
        control.tag === "textarea"
          ? textOf(control).replace(/^\r?\n/, "")
          : (control.attributes.get("value") ?? ""),
      legend: this.legend,
      context: this.takeContext(),
      label: label || collapse(name.replace(/[_-]+/g, " ")),
      placeholder: collapse(control.attributes.get("placeholder") ?? ""),
      hint: constraints.join(", "),
    });
  }
}

function hasOther(field: Extract<FormField, { kind: "choice" }>): boolean {
  return (
    !field.select &&
    field.options.length > 1 &&
    !field.options.some((option) => /^\s*other\b/i.test(option.label))
  );
}

function truncate(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length - 1).trimEnd()}…`;
}

function questionId(field: FormField, index: number): string {
  return field.name.length > 0 &&
    field.name.trim() === field.name &&
    field.name !== SUBMIT_QUESTION_ID &&
    field.name !== "__proto__" &&
    !field.name.startsWith("cox-omp-field-")
    ? field.name
    : `cox-omp-field-${index}`;
}

function question(field: FormField, index: number): OmpFormQuestion {
  const id = questionId(field, index);
  const title = field.legend || field.label;
  const header = truncate(collapse(title) || "Question", 80);
  const parts = [...(field.legend ? [field.legend] : []), ...field.context];
  if (field.label && field.label !== field.legend) parts.push(field.label);
  if (field.kind === "text") {
    const hint = [field.hint, field.placeholder].filter((part) => part.length > 0).join("; ");
    if (hint.length > 0) parts.push(`Hint: ${hint}`);
  }
  if (field.kind === "choice" && field.required) parts.push("Hint: required");
  const body = parts.join("\n\n").trim() || collapse(field.name) || header;
  if (field.kind === "text")
    return {
      id,
      header,
      question: body,
      options: [],
      multiSelect: false,
      allowCustomAnswer: true,
      ompFormField: field.freeText ? "text" : "input",
      initialAnswer: field.value,
    };
  if (field.kind === "card")
    return {
      id,
      header,
      question: body,
      options: [
        { label: field.yes, description: field.yes },
        { label: field.no, description: field.no },
      ],
      multiSelect: false,
      allowCustomAnswer: false,
      ompFormField: "card",
      required: false,
    };
  const used = new Set<string>();
  for (const option of field.options) {
    const base = collapse(option.label) || collapse(option.value) || "Empty value";
    let label = base;
    for (let suffix = 2; used.has(label); suffix++) label = `${base} (${suffix})`;
    used.add(label);
    option.label = label;
  }
  const options = field.options.flatMap((option) =>
    option.disabled ? [] : [{ label: option.label, description: option.label }],
  );
  const initialSelections: string[] = [];
  for (const option of field.options) {
    if (!option.checked || option.disabled) continue;
    initialSelections.push(option.label);
    if (!field.multi) break;
  }
  if (field.select && !field.multi && options[0] && !field.options.some((option) => option.checked))
    initialSelections.push(options[0].label);
  return {
    id,
    header,
    question: body,
    options,
    ompFormField: "choice",
    multiSelect: field.multi,
    allowCustomAnswer: hasOther(field),
    ...(!field.multi && (!field.select || initialSelections.length === 0)
      ? { required: false }
      : {}),
    ...(initialSelections.length > 0 ? { initialSelections } : {}),
  };
}

export function parseOmpForm(html: string): OmpForm {
  const document = parseHtml(html);
  const builder = new FormBuilder(find(document, "form") ?? document);
  const fields = builder.build();
  return {
    fields,
    questions:
      fields.length > 0
        ? fields.map((field, index) => question(field, index))
        : [
            {
              id: SUBMIT_QUESTION_ID,
              header: "Form",
              question: builder.text.join("\n\n") || "Submit the form.",
              options: [{ label: "Submit", description: "Submit the form." }],
              multiSelect: false,
              allowCustomAnswer: false,
            },
          ],
  };
}

function answerParts(raw: unknown): {
  readonly selected: string[];
  readonly text: string | undefined;
} {
  const answer = typeof raw === "object" && raw !== null ? (raw as PiRpcRecord) : {};
  return {
    selected: Array.isArray(answer.selected)
      ? answer.selected.filter((value): value is string => typeof value === "string")
      : [],
    text: typeof answer.text === "string" ? answer.text : undefined,
  };
}

export function ompFormData(form: OmpForm, answers: unknown): Record<string, unknown> {
  const answered = typeof answers === "object" && answers !== null ? (answers as PiRpcRecord) : {};
  const data: Record<string, unknown> = Object.create(null);
  for (const [index, field] of form.fields.entries()) {
    const { selected, text } = answerParts(answered[questionId(field, index)]);
    if (field.kind === "text") {
      data[field.name] = text !== undefined ? text : field.value;
      continue;
    }
    if (field.kind === "card") {
      if (selected[0] === field.yes) data[field.name] = true;
      else if (selected[0] === field.no) data[field.name] = false;
      continue;
    }
    const other = text !== undefined && hasOther(field) ? text.trim() : "";
    if (field.multi && field.options.length > 1) {
      const checked = new Set(selected);
      const values = new Set<string>();
      for (const option of field.options) {
        if (!option.disabled && checked.has(option.label)) values.add(option.value);
      }
      if (other) values.add(other);
      if (values.size > 0) data[field.name] = [...values];
      continue;
    }
    const value =
      other ||
      field.options.find((option) => !option.disabled && option.label === selected[0])?.value;
    if (value !== undefined) data[field.name] = value;
  }
  return data;
}
