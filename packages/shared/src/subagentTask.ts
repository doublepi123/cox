export const OMP_WORKPOOL_ITEM_MARKER = "/workpool:";

export function isOmpWorkpoolItem(item: {
  readonly type: string;
  readonly origin?: string;
  readonly nativeItemRef?: { readonly driver?: string; readonly nativeId: string | null } | null;
}): boolean {
  return (
    item.type === "subagent" &&
    item.origin === "provider_native" &&
    item.nativeItemRef?.driver === "omp" &&
    item.nativeItemRef.nativeId?.includes(OMP_WORKPOOL_ITEM_MARKER) === true
  );
}

const ASSIGNMENT_PREFIX = /^\s*Complete assignment thoroughly:\s*/i;
const WORKPOOL_OPEN = /^<workpool\b[^>]*>/i;
const ITEM_ONE_HEADING = /^[ \t]*##[ \t]+Item[ \t]+1\b[^\r\n]*(?:\r\n|\n|$)/im;
const setOf = (values: string) => new Set(values.split("|"));
const GENERIC_ROLE_TITLES = setOf(
  "agent|assistant|builder|coder|default|explore|explorer|general|general purpose|general-purpose|helper|planner|reviewer|runner|scout|search|seance|security-reviewer|sonic|subagent|task|worker",
);
const TARGET_HEADINGS = setOf(
  "affected files|file|files|target|target file|target files|targets|改动文件|文件|目标|目标文件|涉及文件",
);
const SKIP_HEADINGS = setOf(
  "acceptance|acceptance criteria|background|context|note|notes|summary|test|testing|tests|verification|verify|上下文|备注|摘要|测试|背景|说明|验收|验收标准|验证",
);
const EXTRA_HEADINGS = setOf(
  "action|actions|change|changes|constraints|deliverable|deliverables|done when|expected outcome|expected result|goal|goals|implementation|instruction|instructions|objective|objectives|output|outputs|plan|requirement|requirements|scope|step|steps|success criteria|task|tasks|todo|待办|修改|修改内容|变更|变更内容|实现|改动|改动内容|指令|改动说明|要求|计划|任务|步骤|约束|范围|输出|需求",
);
const GENERIC_HEADINGS = new Set([...TARGET_HEADINGS, ...SKIP_HEADINGS, ...EXTRA_HEADINGS]);
const ROLE_SEPARATOR = /\s*[·:–—-]\s*$/u;
const LIST_MARKERS = [
  /^[-*+•]\s+/u,
  /^\[[ xX]\]\s*/u,
  /^\(\d+\)\s*/u,
  /^（\d+）\s*/u,
  /^\d+[)、）]\s*/u,
  /^\d+(?:\.\d+)*\.\s+/u,
  /^[①②③④⑤⑥⑦⑧⑨⑩]\s*/u,
];

function normalizeLabel(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .replace(/^Subagent:\s*/i, "")
    .replace(/\s+/gu, " ")
    .replace(ROLE_SEPARATOR, "")
    .trim();
}

function isGenericTitle(title: string, role?: string | null): boolean {
  const normalized = normalizeLabel(title).toLowerCase();
  if (normalized.length === 0) return true;
  const normalizedRole = normalizeLabel(role).toLowerCase();
  return normalized === normalizedRole || GENERIC_ROLE_TITLES.has(normalized);
}

function normalizeHeadingText(text: string): string {
  return text
    .trim()
    .replace(/^[`*_~]+|[`*_~]+$/gu, "")
    .replace(/[\s:：.。!！?？]+$/u, "")
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

function isGenericHeadingText(text: string): boolean {
  const normalized = normalizeHeadingText(text);
  return GENERIC_HEADINGS.has(normalized) || /^item\s+\d+$/u.test(normalized);
}

function classifyHeading(text: string): "operation" | "target" | "skip" {
  const normalized = normalizeHeadingText(text);
  if (TARGET_HEADINGS.has(normalized)) return "target";
  if (SKIP_HEADINGS.has(normalized)) return "skip";
  return "operation";
}

function cleanTitleText(text: string): string | null {
  const cleaned = text
    .replace(/[ \t]+/gu, " ")
    .trim()
    .replace(/^[`*_~]+|[`*_~]+$/gu, "")
    .trim();
  return cleaned.length === 0 ? null : cleaned;
}

interface MarkdownLine {
  readonly heading: string | null;
  readonly text: string;
  readonly list: boolean;
}

function parseMarkdownLine(raw: string): MarkdownLine | null {
  const line = raw.trim();
  if (line.length === 0) return null;
  const headingMatch = /^[ \t]{0,3}#{1,6}[ \t]+(.*)$/u.exec(line);
  if (headingMatch !== null) {
    const heading = headingMatch[1]!.replace(/[ \t]+#+[ \t]*$/u, "").trim();
    const text = cleanTitleText(heading);
    return text === null ? null : { heading, text, list: false };
  }
  let text = line;
  let list = false;
  for (let pass = 0; pass < 4; pass += 1) {
    let next = text.replace(/^>\s*/u, "");
    for (const marker of LIST_MARKERS) {
      const stripped = next.replace(marker, "");
      if (stripped !== next) {
        list = true;
        next = stripped;
      }
    }
    next = next.trim();
    if (next === text) break;
    text = next;
  }
  if (text.length === 0 || /^[-*_]{3,}$/u.test(text) || text.startsWith("```")) return null;
  return { heading: null, text: text.replace(/[ \t]+/gu, " "), list };
}

function parseMarkdownHeading(raw: string): string | null {
  return parseMarkdownLine(raw)?.heading ?? null;
}

export function isSubagentTemplateHeading(title: string): boolean {
  const trimmed = title.trim();
  const direct = parseMarkdownHeading(trimmed);
  if (direct !== null) return isGenericHeadingText(direct);
  const separator = trimmed.indexOf(" · ");
  if (separator <= 0) return false;
  const heading = parseMarkdownHeading(trimmed.slice(separator + 3));
  return heading !== null && isGenericHeadingText(heading);
}

export function isSubagentAssignmentTemplate(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  return ASSIGNMENT_PREFIX.test(value) || WORKPOOL_OPEN.test(value.trimStart());
}

function stripAssignmentPrefix(value: string): string {
  const source = value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
  const match = ASSIGNMENT_PREFIX.exec(source);
  return match === null ? source : source.slice(match[0].length);
}

function workpoolObjective(value: string): string | null {
  const trimmed = value.trimStart();
  const open = WORKPOOL_OPEN.exec(trimmed);
  if (open === null) return null;
  const body = trimmed.slice(open[0].length);
  const close = body.indexOf("</workpool>");
  const content = close === -1 ? body : body.slice(0, close);
  const heading = ITEM_ONE_HEADING.exec(content);
  if (heading === null) return null;
  const objective = content.slice(heading.index + heading[0].length).trim();
  return objective.length === 0 ? null : objective;
}

interface LineInfo {
  readonly line: string;
  readonly start: number;
  readonly end: number;
}

function firstNonEmptyLine(text: string): LineInfo | null {
  let index = 0;
  while (index < text.length) {
    const newline = text.indexOf("\n", index);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(index, end).trim();
    if (line.length > 0) {
      return { line, start: index, end: newline === -1 ? text.length : newline + 1 };
    }
    if (newline === -1) break;
    index = newline + 1;
  }
  return null;
}

function hasPathShape(token: string): boolean {
  return token.includes("/") || token.includes("\\") || /\.[A-Za-z0-9]{1,12}$/u.test(token);
}

function targetNameFromToken(token: string): string {
  let value = token;
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(value)) {
    try {
      value = new URL(value).pathname;
    } catch {
      return "";
    }
  } else {
    value = value.replace(/[?#].*$/u, "");
    const scp = /^[^\s/@]+@[^\s/:]+:(.+)$/u.exec(value);
    if (scp !== null) value = scp[1]!;
    else {
      const at = value.lastIndexOf("@");
      if (at >= 0) value = value.slice(at + 1);
      if (!/^[A-Za-z]:[\\/]/u.test(value) && !/[\\/]/u.test(value)) {
        const colon = value.lastIndexOf(":");
        if (colon > 0) value = value.slice(colon + 1);
      }
    }
    value = value.replace(/:\d+(?::\d+)?$/u, "");
  }
  const parts = value
    .split(/[\\/]+/u)
    .filter((part) => part.length > 0 && part !== "." && part !== "..");
  let name = parts.at(-1) ?? "";
  if (name.length === 0) return "";
  name = name
    .replace(/[\u0000-\u001f\u007f]+/gu, "")
    .replace(/[^\p{L}\p{N}._@+-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[-.]+|[-.]+$/gu, "");
  if (name.length === 0 || name === "." || name === "..") return "";
  return name.length > 64 ? name.slice(0, 64) : name;
}

function targetFromText(text: string, allowBare: boolean): string | null {
  let value = text.trim();
  const link = /^\[[^\]]*\]\(([^)]+)\)/u.exec(value);
  if (link !== null) value = link[1]!.trim();
  value = value.replace(/^[`"'“”‘’]+/u, "");
  const match = /^[^\s`"'<>()[\]{},;，。；：、（）]+/u.exec(value);
  if (match === null) return null;
  const token = match[0]!.replace(/[.,;!?]+$/u, "");
  if (token.length === 0) return null;
  const pathLike = hasPathShape(token);
  if (!pathLike && (!allowBare || /\s/u.test(text.trim()))) return null;
  const name = targetNameFromToken(token);
  return name.length === 0 ? null : name;
}

interface MarkdownTask {
  readonly title: string | null;
  readonly target: string | null;
}

function readMarkdownTask(text: string): MarkdownTask {
  const first = firstNonEmptyLine(text);
  if (first === null) return { title: null, target: null };
  const firstLine = parseMarkdownLine(first.line);
  if (firstLine === null) return { title: null, target: null };
  if (firstLine.heading === null || !isGenericHeadingText(firstLine.heading)) {
    return {
      title: firstLine.text,
      target: targetFromText(firstLine.text, false),
    };
  }
  let section = classifyHeading(firstLine.heading);
  let title: string | null = null;
  let target: string | null = null;
  let index = first.end;
  while (index < text.length) {
    const newline = text.indexOf("\n", index);
    const end = newline === -1 ? text.length : newline;
    const parsed = parseMarkdownLine(text.slice(index, end));
    index = newline === -1 ? text.length : newline + 1;
    if (parsed === null) continue;
    if (parsed.heading !== null) {
      if (isGenericHeadingText(parsed.heading)) {
        section = classifyHeading(parsed.heading);
      } else if (title === null) {
        title = parsed.text;
      }
      continue;
    }
    if (section === "target") {
      if (target === null) target = targetFromText(parsed.text, true);
      continue;
    }
    if (section === "skip" || title !== null) continue;
    title = parsed.text;
    if (target !== null) break;
  }
  return { title, target };
}

function taskFromPrompt(prompt: string): MarkdownTask {
  const text = stripAssignmentPrefix(prompt);
  const workpool = workpoolObjective(text);
  if (workpool !== null) return readMarkdownTask(workpool);
  if (isSubagentAssignmentTemplate(text)) return { title: null, target: null };
  return readMarkdownTask(text);
}

function explicitTaskTitle(title: string, role?: string | null): string | null {
  const trimmed = title.trim();
  if (trimmed.length === 0 || isSubagentAssignmentTemplate(trimmed)) return null;
  if (isSubagentTemplateHeading(trimmed)) return null;
  const parsed = parseMarkdownLine(trimmed);
  if (parsed?.heading != null) return parsed.text;
  const separator = trimmed.indexOf(" · ");
  if (separator > 0) {
    const prefix = trimmed.slice(0, separator).trim();
    const description = parseMarkdownLine(trimmed.slice(separator + 3));
    if (description?.heading != null) {
      return isGenericHeadingText(description.heading) ? null : `${prefix} · ${description.text}`;
    }
  }
  return isGenericTitle(trimmed, role) ? null : trimmed;
}

export function subagentTaskTitle(
  title: string | null,
  prompt: string,
  role?: string | null,
): string | null {
  const explicit = explicitTaskTitle(title ?? "", role);
  if (explicit !== null) return explicit;
  const task = taskFromPrompt(prompt);
  return task.title ?? task.target;
}

export function subagentTaskObjective(prompt: string | null | undefined): string | null {
  if (prompt === null || prompt === undefined) return null;
  const text = stripAssignmentPrefix(prompt);
  const workpool = workpoolObjective(text);
  if (workpool !== null) return workpool;
  if (isSubagentAssignmentTemplate(text)) return null;
  const objective = text.trim();
  return objective.length === 0 ? null : objective;
}

export function subagentTaskTarget(prompt: string | null | undefined): string | null {
  if (prompt === null || prompt === undefined) return null;
  return taskFromPrompt(prompt).target;
}
