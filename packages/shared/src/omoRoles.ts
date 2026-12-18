import { OMO_REASONING_LEVELS, type OmoReasoningLevel } from "@t3tools/contracts";

export type OmoRoleKind = "agent" | "category";

export interface OmoRoleRung {
  readonly model: string;
  readonly reasoning?: OmoReasoningLevel;
}

export interface OmoRoleInfo {
  readonly name: string;
  readonly kind: OmoRoleKind;
  readonly title: string;
  readonly summary: string;
  readonly officialChain: ReadonlyArray<OmoRoleRung>;
}

export interface OmoCatalogModel {
  readonly slug: string;
  readonly modelId?: string;
  readonly reasoningLevels?: ReadonlyArray<OmoReasoningLevel>;
}

export interface OmoOfficialAssignment {
  readonly model: string;
  readonly reasoning: OmoReasoningLevel | "";
}

const OMO_MODEL_ALIASES: Readonly<Partial<Record<string, ReadonlyArray<string>>>> = {
  "deepseek-flash": ["deepseek-v4-1-flash", "deepseek-v4-flash"],
};

export const OMO_NATIVE_AGENT_ROLES: ReadonlyArray<OmoRoleInfo> = [
  {
    name: "explore",
    kind: "agent",
    title: "Codebase search",
    summary: "Finds where things live in a codebase and which file holds a given behavior.",
    officialChain: [
      { model: "kimi-for-coding-highspeed", reasoning: "off" },
      { model: "gpt-6-luna-fast", reasoning: "low" },
      { model: "claude-haiku-5-5", reasoning: "medium" },
      { model: "deepseek-flash", reasoning: "max" },
      { model: "qwen3.7-plus" },
      { model: "minimax-m2.7" },
    ],
  },
  {
    name: "librarian",
    kind: "agent",
    title: "External research",
    summary:
      "Researches multiple repositories, remote codebases, official documentation and implementation examples.",
    officialChain: [
      { model: "kimi-for-coding-highspeed", reasoning: "off" },
      { model: "gpt-6-luna-fast", reasoning: "low" },
      { model: "claude-haiku-5-5", reasoning: "medium" },
      { model: "deepseek-flash", reasoning: "max" },
      { model: "qwen3.7-plus" },
      { model: "minimax-m2.7" },
    ],
  },
  {
    name: "plan-consultant",
    kind: "agent",
    title: "Pre-planning consultant",
    summary:
      "Identifies hidden intentions, ambiguities and likely AI failure points before planning; runs once per plan.",
    officialChain: [
      { model: "claude-fable-5-2", reasoning: "max" },
      { model: "claude-fable-5-1", reasoning: "max" },
      { model: "claude-opus-5-5", reasoning: "max" },
      { model: "kimi-k3.1-pro", reasoning: "max" },
      { model: "kimi-k3", reasoning: "max" },
    ],
  },
  {
    name: "plan-reviewer",
    kind: "agent",
    title: "Plan review",
    summary:
      "Reviews work plans for clarity, verifiability and completeness; runs once per review round.",
    officialChain: [
      { model: "gpt-6.3-astra", reasoning: "xhigh" },
      { model: "gpt-6.3-astra", reasoning: "high" },
      { model: "claude-opus-5-5", reasoning: "max" },
      { model: "gemini-4-argon", reasoning: "high" },
      { model: "gemini-3.1-pro", reasoning: "high" },
      { model: "glm-5.2" },
    ],
  },
];

export const OMO_NATIVE_CATEGORY_ROLES: ReadonlyArray<OmoRoleInfo> = [
  {
    name: "visual-engineering",
    kind: "category",
    title: "Visual engineering",
    summary:
      "Handles visual design, UI and UX, frontend work, styling, animation and design systems.",
    officialChain: [
      { model: "claude-fable-5-2", reasoning: "max" },
      { model: "claude-fable-5-1", reasoning: "max" },
      { model: "claude-opus-5-5", reasoning: "max" },
      { model: "kimi-k3.1-pro", reasoning: "max" },
    ],
  },
  {
    name: "architect",
    kind: "category",
    title: "Architecture",
    summary:
      "Handles big-picture system design and broad debugging across many sources; implements when needed.",
    officialChain: [
      { model: "claude-fable-5-2", reasoning: "xhigh" },
      { model: "claude-fable-5-1", reasoning: "xhigh" },
    ],
  },
  {
    name: "ultrabrain",
    kind: "category",
    title: "Hard logic tasks",
    summary: "Used only for genuinely hard, logic-heavy tasks with clear goals.",
    officialChain: [
      { model: "gpt-6.3-astra", reasoning: "max" },
      { model: "gpt-6.2-astra", reasoning: "max" },
    ],
  },
  {
    name: "deep",
    kind: "category",
    title: "Deep work",
    summary:
      "Handles one goal with one deliverable whose mechanism must be traced before it changes; several goals go out as parallel calls.",
    officialChain: [
      { model: "gpt-6.3-astra", reasoning: "medium" },
      { model: "gpt-6.2-astra", reasoning: "medium" },
    ],
  },
  {
    name: "artistry",
    kind: "category",
    title: "Creative problem solving",
    summary: "Handles unconventional, creative problem solving and design.",
    officialChain: [
      { model: "claude-fable-5-2", reasoning: "max" },
      { model: "claude-fable-5-1", reasoning: "max" },
      { model: "claude-opus-5-5", reasoning: "max" },
      { model: "kimi-k3.1-pro", reasoning: "max" },
    ],
  },
  {
    name: "quick",
    kind: "category",
    title: "Quick edits",
    summary: "Handles trivial tasks such as single-file changes and typo fixes.",
    officialChain: [
      { model: "gpt-6-luna-fast", reasoning: "low" },
      { model: "claude-haiku-5-5", reasoning: "medium" },
      { model: "deepseek-flash", reasoning: "off" },
      { model: "qwen3.6-flash", reasoning: "low" },
      { model: "minimax-m3" },
      { model: "minimax-m2.7" },
      { model: "grok-4.20-0309-non-reasoning" },
      { model: "glm-5.3-flash", reasoning: "low" },
      { model: "mimo-v2.6-flash", reasoning: "low" },
    ],
  },
  {
    name: "unspecified-low",
    kind: "category",
    title: "General low effort",
    summary: "Handles general low-complexity work that fits no other category.",
    officialChain: [
      { model: "claude-sonnet-5-5", reasoning: "medium" },
      { model: "mimo-v2.6-pro", reasoning: "high" },
      { model: "grok-4.7", reasoning: "xhigh" },
      { model: "glm-5.3", reasoning: "high" },
      { model: "gpt-6.2-sol", reasoning: "medium" },
      { model: "gpt-6.1-sol", reasoning: "medium" },
      { model: "gpt-5.6-sol", reasoning: "medium" },
      { model: "claude-sonnet-5", reasoning: "low" },
      { model: "qwen3.8-max", reasoning: "xhigh" },
      { model: "qwen3.8-max", reasoning: "high" },
      { model: "deepseek-v4-pro", reasoning: "max" },
      { model: "mimo-v2.5-pro", reasoning: "high" },
    ],
  },
  {
    name: "unspecified-high",
    kind: "category",
    title: "General high effort",
    summary: "Handles general high-complexity work that fits no other category.",
    officialChain: [
      { model: "claude-opus-5-5", reasoning: "medium" },
      { model: "glm-5.3", reasoning: "max" },
      { model: "kimi-k3.1-pro", reasoning: "max" },
    ],
  },
  {
    name: "writing",
    kind: "category",
    title: "Writing",
    summary: "Handles documentation, technical writing and prose editing.",
    officialChain: [
      { model: "gemini-4-argon", reasoning: "low" },
      { model: "claude-opus-5-5", reasoning: "low" },
      { model: "claude-opus-4-6", reasoning: "max" },
    ],
  },
];

export const OMO_MAIN_AGENT_CHAIN: ReadonlyArray<OmoRoleRung> = [
  { model: "claude-opus-5-5", reasoning: "medium" },
  { model: "claude-fable-5-2", reasoning: "medium" },
  { model: "kimi-k3.1-pro", reasoning: "max" },
];

export const OMO_LEGACY_AGENT_NAMES: ReadonlyArray<string> = [
  "sisyphus",
  "hephaestus",
  "oracle",
  "prometheus",
  "metis",
  "momus",
  "atlas",
  "multimodal-looker",
];

export const OMO_LEGACY_CATEGORY_NAMES: ReadonlyArray<string> = ["deep-low", "deep-high"];

export function omoRoleInfo(kind: OmoRoleKind, name: string): OmoRoleInfo | undefined {
  if (kind === "agent") return OMO_NATIVE_AGENT_ROLES.find((role) => role.name === name);
  const canonicalName = OMO_LEGACY_CATEGORY_NAMES.includes(name) ? "deep" : name;
  return OMO_NATIVE_CATEGORY_ROLES.find((role) => role.name === canonicalName);
}

export function canonicalOmoCategoryAssignments<Value>(
  value: Readonly<Record<string, Value>>,
): Record<string, Value> {
  const entries = Object.entries(value);
  const result: Record<string, Value> = Object.fromEntries(
    entries.filter(([name]) => !OMO_LEGACY_CATEGORY_NAMES.includes(name)),
  );
  if (Object.hasOwn(result, "deep")) return result;
  for (const legacyName of OMO_LEGACY_CATEGORY_NAMES) {
    const legacy = entries.find(([name]) => name === legacyName);
    if (legacy) return { ...result, deep: legacy[1] };
  }
  return result;
}

function normalizeOmoModelId(id: string): string {
  return id
    .slice(id.lastIndexOf("/") + 1)
    .toLowerCase()
    .replaceAll(".", "-");
}

function indexCatalog(
  models: ReadonlyArray<OmoCatalogModel>,
): ReadonlyMap<string, OmoCatalogModel> {
  const byId = new Map<string, OmoCatalogModel>();
  for (const model of models) {
    const key = normalizeOmoModelId(model.modelId ?? model.slug);
    if (!byId.has(key)) byId.set(key, model);
  }
  return byId;
}

function firstCatalogMatch(
  ids: ReadonlyArray<string>,
  byId: ReadonlyMap<string, OmoCatalogModel>,
): OmoCatalogModel | undefined {
  for (const id of ids) {
    const model = byId.get(id);
    if (model) return model;
  }
  return undefined;
}

function candidateIds(id: string): ReadonlyArray<string> {
  return [id, ...(OMO_MODEL_ALIASES[id] ?? [])];
}

function findRungModel(
  rungModel: string,
  byId: ReadonlyMap<string, OmoCatalogModel>,
): OmoCatalogModel | undefined {
  const id = normalizeOmoModelId(rungModel);
  const exact = firstCatalogMatch(candidateIds(id), byId);
  if (exact || !id.endsWith("-fast")) return exact;
  return firstCatalogMatch(candidateIds(id.slice(0, -"-fast".length)), byId);
}

function reasoningIndex(level: OmoReasoningLevel): number {
  return OMO_REASONING_LEVELS.indexOf(level);
}

function nearestSupportedReasoning(
  target: OmoReasoningLevel,
  supported: ReadonlyArray<OmoReasoningLevel>,
): OmoReasoningLevel {
  const targetIndex = reasoningIndex(target);
  return supported.reduce((best, level) => {
    const distance = Math.abs(reasoningIndex(level) - targetIndex);
    const bestDistance = Math.abs(reasoningIndex(best) - targetIndex);
    if (distance < bestDistance) return level;
    if (distance === bestDistance && reasoningIndex(level) > reasoningIndex(best)) return level;
    return best;
  });
}

function assignedReasoning(rung: OmoRoleRung, model: OmoCatalogModel): OmoReasoningLevel | "" {
  const supported = model.reasoningLevels ?? [];
  if (!rung.reasoning || supported.length === 0) return "";
  if (supported.includes(rung.reasoning)) return rung.reasoning;
  return nearestSupportedReasoning(rung.reasoning, supported);
}

export function officialOmoAssignment(
  role: OmoRoleInfo | ReadonlyArray<OmoRoleRung>,
  models: ReadonlyArray<OmoCatalogModel>,
): OmoOfficialAssignment | undefined {
  const chain = "officialChain" in role ? role.officialChain : role;
  const byId = indexCatalog(models);
  for (const rung of chain) {
    const model = findRungModel(rung.model, byId);
    if (model) return { model: model.slug, reasoning: assignedReasoning(rung, model) };
  }
  return undefined;
}

export function officialOmoFallbackChain(
  role: OmoRoleInfo | ReadonlyArray<OmoRoleRung>,
  models: ReadonlyArray<OmoCatalogModel>,
  primarySlug: string,
): ReadonlyArray<string> {
  const chain = "officialChain" in role ? role.officialChain : role;
  const byId = indexCatalog(models);
  const fallbacks: string[] = [];
  for (const rung of chain) {
    const model = findRungModel(rung.model, byId);
    if (model && model.slug !== primarySlug && !fallbacks.includes(model.slug))
      fallbacks.push(model.slug);
    if (fallbacks.length === 3) break;
  }
  return fallbacks;
}
