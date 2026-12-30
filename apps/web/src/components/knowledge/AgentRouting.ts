import {
  isReasoningSelect,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import type { ModelSelection, RuntimeMode, TaskSpecialty } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveCompatibleRuntimeMode } from "../chat/runtimeModeConfig";
import type { useAgentOptions } from "./AgentDirectory";
import { specialists } from "./AgentSpecialists";

type Roster = Pick<ReturnType<typeof useAgentOptions>, "agents" | "modelsFor" | "preferred">;

const families = {
  astra: /\bastra\b/i,
  grok: /\bgrok/i,
  luna: /\bluna\b/i,
  glm: /\bglm[\s-]*5[.\s-]?4\b/i,
  kimi: /\bkimi/i,
};

const priority = {
  orchestrator: ["astra", "luna", "kimi", "glm"],
  explorer: ["grok", "luna", "kimi", "astra"],
  librarian: ["luna", "grok", "kimi", "astra"],
  oracle: ["astra", "kimi", "glm", "luna"],
  engineer: ["glm", "astra", "kimi", "luna"],
  designer: ["astra", "luna", "glm", "kimi"],
  reviewer: ["kimi", "astra", "glm", "luna"],
  qa: ["luna", "grok", "astra", "kimi"],
} as const satisfies Record<TaskSpecialty, readonly (keyof typeof families)[]>;

export function sameModel(left: ModelSelection, right: ModelSelection | null) {
  return left.instanceId === right?.instanceId && left.model === right.model;
}

export function reasoningFor(roster: Roster, selection: ModelSelection) {
  const agent = roster.agents.find((a) => a.instanceId === selection.instanceId);
  const caps = agent?.models.find((m) => m.slug === selection.model)?.capabilities;
  const descriptor = caps?.optionDescriptors?.find(
    (option) => option.role === "reasoning" || isReasoningSelect(option),
  );
  if (descriptor?.type !== "select") return null;
  const options = selectableProviderOptionChoices(descriptor);
  return options.length ? { id: descriptor.id, options } : null;
}

export function agentModels(roster: Roster) {
  return roster.agents.flatMap((agent) => {
    const { modes } = resolveCompatibleRuntimeMode(
      "approval-required",
      agent.snapshot.supportedRuntimeModes,
    );
    return roster
      .modelsFor(agent.instanceId)
      .filter((m) => !m.isLegacy)
      .map((m) => ({
        selection: createModelSelection(agent.instanceId, m.slug),
        driver: agent.driverKind,
        name: `${agent.displayName} · ${m.name}`,
        identifiers: [m.slug, m.name, ...(m.aliases ?? [])].join(" ").replaceAll("_", "-"),
        modes,
        isDefault: m.isDefault,
      }));
  });
}

export type AgentOverrides = {
  readonly model?: ModelSelection | null;
  readonly runtimeMode?: RuntimeMode;
  readonly fallbacks?: readonly ModelSelection[];
};

export function specialistRoute(
  roster: Roster,
  specialty: TaskSpecialty,
  manual: AgentOverrides = {},
) {
  const mode = manual.runtimeMode ?? specialists[specialty].mode;
  const familiesForRole = priority[specialty];
  const candidates = agentModels(roster)
    .flatMap((candidate) => {
      if (!candidate.modes.includes(mode) && (manual.runtimeMode || mode === "approval-required"))
        return [];
      const rank = familiesForRole.findIndex((family) =>
        families[family].test(candidate.identifiers),
      );
      const preferred = sameModel(candidate.selection, roster.preferred);
      return [
        {
          ...candidate,
          leaderRank:
            specialty !== "orchestrator" || manual.model !== undefined
              ? 0
              : !candidate.modes.includes(mode)
                ? 2
                : candidate.driver === "codex"
                  ? 0
                  : 1,
          rank: rank === -1 ? familiesForRole.length : rank,
          order: preferred ? 0 : candidate.isDefault ? 1 : 2,
        },
      ];
    })
    .sort((a, b) => a.leaderRank - b.leaderRank || a.rank - b.rank || a.order - b.order);
  const withEffort = (selection: ModelSelection) => {
    const descriptor = reasoningFor(roster, selection);
    if (!descriptor) return selection;
    const levels =
      specialty === "explorer" || specialty === "librarian" || specialty === "qa"
        ? ["medium", "low", "high"]
        : ["high", "xhigh", "medium"];
    const effort = levels.find((level) => descriptor.options.some((option) => option.id === level));
    return effort
      ? createModelSelection(selection.instanceId, selection.model, [
          { id: descriptor.id, value: effort },
        ])
      : selection;
  };
  const first = candidates[0];
  const model =
    manual.model !== undefined ? manual.model : first ? withEffort(first.selection) : null;
  const primary = model ?? roster.preferred;
  const supported = candidates.find((c) => sameModel(c.selection, primary))?.modes;
  const runtimeMode =
    manual.runtimeMode ?? (supported && !supported.includes(mode) ? (supported[0] ?? mode) : mode);
  const fallbacks: ModelSelection[] = [];
  for (const { selection, modes } of candidates) {
    if (
      !modes.includes(runtimeMode) ||
      sameModel(selection, primary) ||
      fallbacks.some((m) => sameModel(selection, m))
    )
      continue;
    fallbacks.push(withEffort(selection));
    if (fallbacks.length === 3) break;
  }
  return { model, runtimeMode, fallbacks: manual.fallbacks ?? fallbacks };
}
