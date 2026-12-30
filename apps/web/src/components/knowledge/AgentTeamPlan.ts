import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { TaskSpecialty, type TaskRole } from "@t3tools/contracts";
import type { useTranslation } from "~/i18n";
import { randomUUID } from "~/lib/utils";
import type { useAgentOptions } from "./AgentDirectory";
import { presetProfile } from "./AgentPresets";
import { sameModel, specialistRoute } from "./AgentRouting";
import { specialists } from "./AgentSpecialists";

const legacyProfiles = {
  orchestrator: [
    "统筹 · Orchestrator",
    "2a30e12abdf9efae56bf5558217f1682ae0ae5ecac1f595467f7a62d34729376",
  ],
  explorer: [
    "代码探查 · Explorer",
    "cf62c0a3f60983fe661fe156e5db73f792c456ca1503de427b7ade1a5d56baee",
  ],
  librarian: [
    "文档调研 · Librarian",
    "a4f46bf337439560d49262a15295c402eff3ea58c8e57240ad3dfc6e941a4184",
  ],
  oracle: ["架构诊断 · Oracle", "bf9e260d3e8ebda51a716605d7c83476f326120bc2e9bf2c778b194626745cc7"],
  engineer: [
    "开发修复 · Fixer",
    "88d98727549f63ba96260df5cefb349c19899cb5086f5ad4fdcb9a3c6ca032f4",
  ],
  designer: [
    "界面设计 · Designer",
    "968e36218d14b7ed1303f29d7abaa3d82c36b525f381627b2ae514d81607d766",
  ],
  reviewer: [
    "会审汇总 · Council",
    "0799e21fa5fa2ceeaf319e92a5a26485c2b5df7320d72015a119a8fc1fe5e44c",
  ],
  qa: ["视觉观察 · Observer", "d7f3f149696e92d4fae290199b43189c28196d1096676a0867e43dd1336c2dd8"],
} as const satisfies Record<TaskSpecialty, readonly [string, string]>;

function profileFingerprint(role: TaskRole) {
  const content = [role.instructions, role.shortcuts.map((action) => [action.name, action.text])];
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(content))));
}

type TeamRow = {
  readonly specialty: TaskSpecialty;
  readonly role: TaskRole;
} & (
  | { readonly action: "keep" | "modified" | "add" }
  | { readonly action: "upgrade"; readonly previous: TaskRole }
);

export function defaultTeamPlan(
  roster: ReturnType<typeof useAgentOptions>,
  translation: ReturnType<typeof useTranslation>,
): readonly TeamRow[] {
  return TaskSpecialty.literals.map((specialty): TeamRow => {
    const existing = roster.roles.find((role) => role.specialty === specialty);
    if (
      existing &&
      specialty === "orchestrator" &&
      existing.runtimeMode === "approval-required" &&
      existing.model &&
      roster.agents.some(
        (a) => a.instanceId === existing.model?.instanceId && a.driverKind === "omo",
      )
    ) {
      const preset = specialists.orchestrator;
      const original = [preset.en, preset.zh].some(
        ({ instructions, actions }) =>
          existing.instructions === instructions &&
          existing.shortcuts.length === actions.length &&
          actions.every(
            ([name, text], index) =>
              existing.shortcuts[index]?.name === name && existing.shortcuts[index]?.text === text,
          ),
      );
      const route = specialistRoute(roster, specialty, { runtimeMode: "full-access" });
      if (
        original &&
        route.model &&
        roster.agents.some(
          (a) => a.instanceId === route.model?.instanceId && a.driverKind === "codex",
        )
      ) {
        return {
          action: "upgrade",
          previous: existing,
          specialty,
          role: {
            ...existing,
            ...route,
            fallbacks: (existing.fallbacks ?? route.fallbacks).filter(
              (m) => !sameModel(m, route.model),
            ),
          },
        };
      }
    }
    if (existing) return { action: "keep", specialty, role: existing };
    const [name, fingerprint] = legacyProfiles[specialty];
    const previous = roster.roles.find((role) => !role.specialty && role.name === name);
    if (previous && profileFingerprint(previous) !== fingerprint) {
      return { action: "modified", specialty, role: previous };
    }
    const profile = presetProfile(specialty, roster.roles, translation);
    if (!previous) {
      return {
        action: "add",
        specialty,
        role: {
          id: randomUUID(),
          specialty,
          ...profile,
          ...specialistRoute(roster, specialty),
          skills: "all",
          worktree: false,
          concurrency: specialists[specialty].concurrency,
          budget: null,
        },
      };
    }
    return {
      action: "upgrade",
      previous,
      specialty,
      role: {
        ...previous,
        ...profile,
        specialty,
        ...specialistRoute(roster, specialty, {
          runtimeMode: previous.runtimeMode,
          ...(previous.model ? { model: previous.model } : {}),
          ...(previous.fallbacks ? { fallbacks: previous.fallbacks } : {}),
        }),
        shortcuts: profile.shortcuts.map((action, index) => ({
          ...action,
          id: previous.shortcuts[index]?.id ?? action.id,
        })),
      },
    };
  });
}
