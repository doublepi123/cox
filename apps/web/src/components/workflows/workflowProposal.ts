import type * as Schema from "effect/Schema";

import {
  WORKFLOW_DSL_GUIDE,
  inferTriggerChoice,
  isWorkflowFileName,
  suggestedWorkflowFileName,
  workflowNameFromSource,
  type WorkflowTriggerChoice,
} from "./workflowTemplates";

export interface WorkflowPlanContext {
  readonly projectId?: string | undefined;
  readonly projectPath?: string | undefined;
  readonly file?: string | undefined;
}

export interface WorkflowChatMessage {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly streaming?: boolean | undefined;
}

export interface WorkflowSourceProposal {
  readonly kind: "source";
  readonly id: string;
  readonly messageId: string;
  readonly source: string;
  readonly name: string | null;
  readonly description: string;
  readonly phases: ReadonlyArray<string>;
  readonly stepPhases: Readonly<Record<string, string>>;
  readonly trigger: WorkflowTriggerChoice;
  readonly file: string;
  readonly plan: string;
  readonly projectId?: string | undefined;
  readonly projectPath?: string | undefined;
}

export interface WorkflowRunProposal {
  readonly kind: "run";
  readonly id: string;
  readonly messageId: string;
  readonly workflow: string;
  readonly input: Schema.Json;
  readonly plan: string;
  readonly models: ReadonlyArray<string>;
  readonly phases: ReadonlyArray<string>;
  readonly projectId?: string | undefined;
  readonly projectPath?: string | undefined;
  readonly file?: string | undefined;
}

export type WorkflowChatProposal = WorkflowSourceProposal | WorkflowRunProposal;

export type WorkflowProposalDecision = "dismissed" | "refused" | "accepted";
export type WorkflowProposalDecisions = Readonly<Record<string, WorkflowProposalDecision>>;

const FENCE_PATTERN = /```([^\n`]*)\r?\n([\s\S]*?)```/g;
const TARGET_FILE_LINE =
  /^\s*(?:target\s+(?:workflow\s+)?file|workflow\s+file|file)\s*:\s*(.+?)\s*$/i;
const PROJECT_ID_LINE = /^\s*project\s+id\s*:\s*(.+?)\s*$/i;
const PROJECT_PATH_LINE = /^\s*project(?:\s+(?:folder|path|root))?\s*:\s*(.+?)\s*$/i;
const DESTINATION_LINE = /^\s*destination\s*:\s*(.+?)\s*$/i;

const cleanValue = (value: string): string => {
  const trimmed = value.trim();
  const unwrapped = trimmed.replace(/^[`"']|[`"']$/g, "").trim();
  return unwrapped === "" || /^(?:none|\(none\)|-)$/i.test(unwrapped) ? "" : unwrapped;
};

const stableHash = (value: string): string => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

const proposalId = (messageId: string, kind: string, index: number, content: string): string =>
  `${messageId}:${kind}:${index}:${stableHash(content)}`;

const unescapeString = (value: string): string =>
  value.replace(/\\(n|r|t|\\|["'`])/g, (_match, character: string) => {
    if (character === "n") return "\n";
    if (character === "r") return "\r";
    if (character === "t") return "\t";
    return character;
  });

const stringsInLiteral = (literal: string): ReadonlyArray<string> => {
  const values: Array<string> = [];
  for (const match of literal.matchAll(/(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) {
    const value = unescapeString(match[2] ?? "").trim();
    if (value !== "" && !values.includes(value)) values.push(value);
  }
  return values;
};

const stepPhasesInLiteral = (literal: string): Readonly<Record<string, string>> => {
  const entries: Array<[string, string]> = [];
  for (const match of literal.matchAll(
    /(["'`]?)([\w.-]+)\1\s*:\s*(["'`])((?:\\.|(?!\3)[\s\S])*?)\3/g,
  )) {
    const step = match[2]?.trim() ?? "";
    const phase = unescapeString(match[4] ?? "").trim();
    if (step !== "" && phase !== "") entries.push([step, phase]);
  }
  return Object.fromEntries(entries);
};

export interface WorkflowSourceSummary {
  readonly name: string | null;
  readonly description: string;
  readonly phases: ReadonlyArray<string>;
  readonly stepPhases: Readonly<Record<string, string>>;
  readonly trigger: WorkflowTriggerChoice;
}

export function summarizeWorkflowSource(source: string): WorkflowSourceSummary {
  const descriptionMatch = /\bdescription\s*:\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/.exec(source);
  const phasesMatch = /\bphases\s*:\s*\[([^\]]*)\]/.exec(source);
  const stepPhasesMatch = /\bstepPhases\s*:\s*\{([^}]*)\}/.exec(source);
  const stepPhases = stepPhasesMatch === null ? {} : stepPhasesInLiteral(stepPhasesMatch[1] ?? "");
  const declaredPhases = phasesMatch === null ? [] : stringsInLiteral(phasesMatch[1] ?? "");
  const phases =
    declaredPhases.length > 0 ? declaredPhases : [...new Set(Object.values(stepPhases))];
  return {
    name: workflowNameFromSource(source),
    description: descriptionMatch === null ? "" : unescapeString(descriptionMatch[2] ?? "").trim(),
    phases,
    stepPhases,
    trigger: inferTriggerChoice(source),
  };
}

export function extractWorkflowPlanContext(
  messages: ReadonlyArray<WorkflowChatMessage>,
  fallback: WorkflowPlanContext = {},
): WorkflowPlanContext {
  let projectId: string | undefined;
  let projectPath: string | undefined;
  let file: string | undefined;
  let destination: "global" | "project" | undefined;
  let projectCleared = false;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || message.role !== "user") continue;
    const lines = message.text.split(/\r?\n/);
    for (const line of lines) {
      if (destination !== undefined) break;
      const match = DESTINATION_LINE.exec(line);
      if (match === null) continue;
      const value = cleanValue(match[1] ?? "").toLocaleLowerCase();
      if (/^global\b/.test(value)) destination = "global";
      else if (/^project\b/.test(value)) destination = "project";
    }
    for (const line of lines) {
      if (file === undefined) {
        const match = TARGET_FILE_LINE.exec(line);
        const value = match === null ? "" : cleanValue(match[1] ?? "");
        if (isWorkflowFileName(value)) file = value;
      }
      if (destination === "global" || projectCleared) continue;
      if (projectId === undefined) {
        const match = PROJECT_ID_LINE.exec(line);
        if (match !== null) {
          const raw = match[1] ?? "";
          if (
            /^(?:none|\(none\)|-)$/i.test(
              raw
                .trim()
                .replace(/^[`"']|[`"']$/g, "")
                .trim(),
            )
          ) {
            if (projectPath === undefined) projectCleared = true;
          } else {
            const value = cleanValue(raw);
            if (value !== "") projectId = value;
          }
        }
      }
      if (projectPath === undefined) {
        const match = PROJECT_PATH_LINE.exec(line);
        if (match !== null) {
          const raw = match[1] ?? "";
          if (
            /^(?:none|\(none\)|-)$/i.test(
              raw
                .trim()
                .replace(/^[`"']|[`"']$/g, "")
                .trim(),
            )
          ) {
            if (projectId === undefined) projectCleared = true;
          } else {
            const value = cleanValue(raw);
            if (value !== "") projectPath = value;
          }
        }
      }
    }
  }
  const projectExcluded = destination === "global" || (destination !== "project" && projectCleared);
  const resolvedProjectId = projectExcluded ? undefined : (projectId ?? fallback.projectId);
  const resolvedProjectPath = projectExcluded ? undefined : (projectPath ?? fallback.projectPath);
  const resolvedFile = file ?? fallback.file;
  return {
    ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
    ...(resolvedProjectPath === undefined ? {} : { projectPath: resolvedProjectPath }),
    ...(resolvedFile === undefined ? {} : { file: resolvedFile }),
  };
}

interface FencedBlock {
  readonly info: string;
  readonly tag: string;
  readonly body: string;
}

const fencedBlocks = (text: string): ReadonlyArray<FencedBlock> => {
  const blocks: Array<FencedBlock> = [];
  for (const match of text.matchAll(new RegExp(FENCE_PATTERN.source, "g"))) {
    const info = (match[1] ?? "").trim();
    blocks.push({
      info,
      tag: info.toLocaleLowerCase(),
      body: (match[2] ?? "").trim(),
    });
  }
  return blocks;
};

const proseOutsideFences = (text: string): string =>
  text
    .replace(new RegExp(FENCE_PATTERN.source, "g"), "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const fenceMetadata = (info: string): WorkflowPlanContext => {
  let file: string | undefined;
  let projectId: string | undefined;
  let projectPath: string | undefined;
  for (const match of info.matchAll(/\b(projectId|projectPath|file)=("[^"]*"|'[^']*'|\S+)/g)) {
    const key = match[1];
    const value = cleanValue(match[2] ?? "");
    if (key === "file" && isWorkflowFileName(value)) file = value;
    if (key === "projectId" && value !== "") projectId = value;
    if (key === "projectPath" && value !== "") projectPath = value;
  }
  return {
    ...(file === undefined ? {} : { file }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(projectPath === undefined ? {} : { projectPath }),
  };
};

const isJsonValue = (value: unknown): value is Schema.Json => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") return Object.values(value).every(isJsonValue);
  return false;
};

export function parseWorkflowInputJson(text: string): { readonly value: Schema.Json } | null {
  try {
    const decoded: unknown = JSON.parse(text);
    return isJsonValue(decoded) ? { value: decoded } : null;
  } catch {
    return null;
  }
}

interface ParsedRunBlock {
  readonly workflow: string;
  readonly input: Schema.Json;
  readonly plan: string;
  readonly models: ReadonlyArray<string>;
  readonly phases: ReadonlyArray<string>;
  readonly projectId?: string | undefined;
  readonly projectPath?: string | undefined;
  readonly file?: string | undefined;
}

export function parseWorkflowRunProposal(body: string): ParsedRunBlock | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(body);
  } catch {
    return null;
  }
  if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) return null;
  const record = decoded as Record<string, unknown>;
  const workflow = typeof record.workflow === "string" ? record.workflow.trim() : "";
  if (workflow === "") return null;
  if (!Object.prototype.hasOwnProperty.call(record, "input")) return null;
  const input = record.input;
  if (!isJsonValue(input)) return null;
  if (record.plan !== undefined && typeof record.plan !== "string") return null;
  if (
    record.models !== undefined &&
    (!Array.isArray(record.models) || !record.models.every((model) => typeof model === "string"))
  ) {
    return null;
  }
  if (
    record.phases !== undefined &&
    (!Array.isArray(record.phases) || !record.phases.every((phase) => typeof phase === "string"))
  ) {
    return null;
  }
  const plan = typeof record.plan === "string" ? record.plan.trim() : "";
  const models = Array.isArray(record.models)
    ? [...new Set(record.models.map((model) => model.trim()).filter((model) => model !== ""))]
    : [];
  const phases = Array.isArray(record.phases)
    ? [...new Set(record.phases.map((phase) => phase.trim()).filter((phase) => phase !== ""))]
    : [];
  const file =
    typeof record.file === "string" && isWorkflowFileName(record.file.trim())
      ? record.file.trim()
      : undefined;
  const projectId =
    typeof record.projectId === "string" && record.projectId.trim() !== ""
      ? record.projectId.trim()
      : undefined;
  const projectPath =
    typeof record.projectPath === "string" && record.projectPath.trim() !== ""
      ? record.projectPath.trim()
      : undefined;
  return {
    workflow,
    input,
    plan,
    models,
    phases,
    ...(projectId === undefined ? {} : { projectId }),
    ...(projectPath === undefined ? {} : { projectPath }),
    ...(file === undefined ? {} : { file }),
  };
}

export function parseLatestWorkflowProposals(
  messages: ReadonlyArray<WorkflowChatMessage>,
  fallback: WorkflowPlanContext = {},
): ReadonlyArray<WorkflowChatProposal> {
  let start = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      start = index + 1;
      break;
    }
  }
  if (start >= messages.length) return [];
  const proposals: Array<WorkflowChatProposal> = [];
  for (let index = start; index < messages.length; index += 1) {
    const message = messages[index];
    if (message === undefined || message.role !== "assistant") continue;
    if (message.streaming === true) continue;
    const context = extractWorkflowPlanContext(messages.slice(0, index + 1), fallback);
    const plan = proseOutsideFences(message.text);
    let blockIndex = 0;
    for (const block of fencedBlocks(message.text)) {
      const currentIndex = blockIndex;
      blockIndex += 1;
      const metadata = fenceMetadata(block.info);
      const resolvedProjectId = context.projectId ?? metadata.projectId;
      const resolvedProjectPath = context.projectPath ?? metadata.projectPath;
      const resolvedFile = context.file ?? metadata.file;
      if (block.tag === "cox-workflow" || block.tag.startsWith("cox-workflow ")) {
        const source = block.body;
        if (source === "") continue;
        const summary = summarizeWorkflowSource(source);
        proposals.push({
          kind: "source",
          id: proposalId(message.id, "source", currentIndex, source),
          messageId: message.id,
          source,
          name: summary.name,
          description: summary.description,
          phases: summary.phases,
          stepPhases: summary.stepPhases,
          trigger: summary.trigger,
          file: resolvedFile ?? suggestedWorkflowFileName(source),
          plan,
          ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
          ...(resolvedProjectPath === undefined ? {} : { projectPath: resolvedProjectPath }),
        });
        continue;
      }
      if (block.tag !== "cox-run" && !block.tag.startsWith("cox-run ")) continue;
      const parsed = parseWorkflowRunProposal(block.body);
      if (parsed === null) continue;
      const projectId = resolvedProjectId ?? parsed.projectId;
      const projectPath = resolvedProjectPath ?? parsed.projectPath;
      const file = resolvedFile ?? parsed.file;
      proposals.push({
        kind: "run",
        id: proposalId(message.id, "run", currentIndex, block.body),
        messageId: message.id,
        workflow: parsed.workflow,
        input: parsed.input,
        plan: parsed.plan === "" ? plan : parsed.plan,
        models: parsed.models,
        phases: parsed.phases,
        ...(projectId === undefined ? {} : { projectId }),
        ...(projectPath === undefined ? {} : { projectPath }),
        ...(file === undefined ? {} : { file }),
      });
    }
  }
  return proposals;
}

export const proposalDecisionsKey = (environmentId: string, threadId: string | null): string =>
  `cox.workflow.proposals.v1:${environmentId}:${threadId ?? "draft"}`;

const isDecision = (value: unknown): value is WorkflowProposalDecision =>
  value === "dismissed" || value === "refused" || value === "accepted";

export function parseProposalDecisions(raw: string | null): WorkflowProposalDecisions {
  if (raw === null || raw.trim() === "") return {};
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return {};
  }
  if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) return {};
  const decisions: Record<string, WorkflowProposalDecision> = {};
  for (const [key, value] of Object.entries(decoded)) {
    if (key !== "" && isDecision(value)) decisions[key] = value;
  }
  return decisions;
}

interface DecisionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const browserStorage = (): DecisionStorage | null => {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export function readProposalDecisions(
  key: string,
  storage: Pick<DecisionStorage, "getItem"> | null = browserStorage(),
): WorkflowProposalDecisions {
  if (storage === null) return {};
  try {
    return parseProposalDecisions(storage.getItem(key));
  } catch {
    return {};
  }
}

export function persistProposalDecisions(
  key: string,
  decisions: WorkflowProposalDecisions,
  storage: DecisionStorage | null = browserStorage(),
): void {
  if (storage === null) return;
  try {
    storage.setItem(key, JSON.stringify(decisions));
  } catch {
    return;
  }
}

export interface WorkflowChatPromptInput {
  readonly request: string;
  readonly projectId?: string | null | undefined;
  readonly projectPath?: string | null | undefined;
  readonly file?: string | null | undefined;
  readonly existingSource?: string | null | undefined;
  readonly existingWorkflowName?: string | null | undefined;
}

export function buildWorkflowChatPrompt(input: WorkflowChatPromptInput): string {
  const request = input.request.trim();
  const projectId = input.projectId?.trim() ?? "";
  const projectPath = input.projectPath?.trim() ?? "";
  const file = input.file?.trim() ?? "";
  const existingSource = input.existingSource?.trim() ?? "";
  const existingWorkflowName = input.existingWorkflowName?.trim() ?? "";
  const contextLines = [
    projectPath === "" && projectId === "" ? "Destination: global" : "Destination: project",
    projectPath === "" ? null : `Project: ${projectPath}`,
    projectId === "" ? null : `Project id: ${projectId}`,
    file === "" ? null : `Target file: ${file}`,
    existingWorkflowName === "" ? null : `Existing workflow name: ${existingWorkflowName}`,
  ].filter((line): line is string => line !== null);
  return [
    "You are proposing a Cox workflow for me to review in this chat. Do not start runs, edit files, or call tools that change anything; I approve and save or launch the proposal myself.",
    "",
    "Workflow request:",
    request,
    ...(contextLines.length === 0 ? [] : ["", ...contextLines]),
    ...(existingSource === ""
      ? []
      : ["", "Current workflow source to revise:", "```ts", existingSource, "```"]),
    "",
    "Reply with a short plan for the phases and steps, then exactly one proposal fence:",
    "- For a new or edited workflow, use a cox-workflow fence containing the complete, runnable TypeScript source.",
    "- For starting an existing workflow, use a cox-run fence containing JSON:",
    '  {"workflow":"name","input":{},"plan":"phases and steps","models":["optional model ids"]}',
    "Never execute a workflow or a command yourself.",
    "",
    "Cox workflow DSL reference:",
    WORKFLOW_DSL_GUIDE,
  ].join("\n");
}
