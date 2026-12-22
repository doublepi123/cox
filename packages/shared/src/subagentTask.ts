const ASSIGNMENT_PREFIX = /^\s*Complete assignment thoroughly:\s*/i;
const WORKPOOL_OPEN = /^\s*<workpool\b[^>]*>/i;
const WORKPOOL_CLOSE = /<\/workpool>/i;
const ITEM_ONE_HEADING = /^[ \t]*##[ \t]+Item[ \t]+1\b[^\r\n]*$/im;
const GENERIC_ROLE_TITLES = new Set([
  "agent",
  "assistant",
  "builder",
  "coder",
  "default",
  "explore",
  "explorer",
  "general",
  "general purpose",
  "general-purpose",
  "helper",
  "planner",
  "reviewer",
  "runner",
  "scout",
  "search",
  "seance",
  "security-reviewer",
  "sonic",
  "subagent",
  "task",
  "worker",
]);
const ROLE_SEPARATOR = /\s*[·:–—-]\s*$/u;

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
  if (normalizedRole.length > 0 && normalized === normalizedRole) return true;
  return GENERIC_ROLE_TITLES.has(normalized);
}

export function isSubagentAssignmentTemplate(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  const trimmed = value.trimStart();
  return ASSIGNMENT_PREFIX.test(trimmed) || WORKPOOL_OPEN.test(trimmed);
}

function stripAssignmentPrefix(value: string): string {
  return value
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(ASSIGNMENT_PREFIX, "");
}

function firstLineTitle(objective: string): string | null {
  const end = objective.indexOf("\n");
  const line = (end === -1 ? objective : objective.slice(0, end)).replace(/[ \t]+/gu, " ").trim();
  return line.length === 0 ? null : line;
}

function taskFromObjective(objective: string): {
  readonly title: string;
  readonly objective: string;
} | null {
  const trimmed = objective.trim();
  if (trimmed.length === 0) return null;
  const title = firstLineTitle(trimmed);
  return title === null ? null : { title, objective: trimmed };
}

function workpoolTask(value: string): {
  readonly title: string;
  readonly objective: string;
} | null {
  const open = WORKPOOL_OPEN.exec(value);
  if (open === null) return null;
  const afterOpen = value.slice(open.index + open[0].length);
  const close = WORKPOOL_CLOSE.exec(afterOpen);
  const content = close === null ? afterOpen : afterOpen.slice(0, close.index);
  const heading = ITEM_ONE_HEADING.exec(content);
  if (heading === null) return null;
  return taskFromObjective(content.slice(heading.index + heading[0].length));
}

function readPromptTask(prompt: string): {
  readonly title: string;
  readonly objective: string;
} | null {
  const stripped = stripAssignmentPrefix(prompt);
  if (WORKPOOL_OPEN.test(stripped.trimStart())) return workpoolTask(stripped);
  if (isSubagentAssignmentTemplate(stripped)) return null;
  return taskFromObjective(stripped);
}

export function subagentTaskTitle(
  title: string | null,
  prompt: string,
  role?: string | null,
): string | null {
  const trimmedTitle = title?.trim() ?? "";
  if (
    trimmedTitle.length > 0 &&
    !isSubagentAssignmentTemplate(trimmedTitle) &&
    !isGenericTitle(trimmedTitle, role)
  ) {
    return trimmedTitle;
  }
  return readPromptTask(prompt)?.title ?? null;
}

export function subagentTaskObjective(prompt: string | null | undefined): string | null {
  if (prompt === null || prompt === undefined) return null;
  return readPromptTask(prompt)?.objective ?? null;
}
