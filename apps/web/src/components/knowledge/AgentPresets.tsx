import { TaskSpecialty, type TaskRole } from "@t3tools/contracts";
import {
  BracesIcon,
  CheckIcon,
  type LucideIcon,
  ClipboardListIcon,
  FilePenLineIcon,
  FlaskConicalIcon,
  PanelsTopLeftIcon,
  ScanSearchIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { cn, randomUUID } from "~/lib/utils";
import type { useAgentOptions } from "./AgentDirectory";
import { type AgentOverrides, sameModel, specialistRoute } from "./AgentRouting";
import { specialistNames, specialists } from "./AgentSpecialists";

const presets = [
  {
    label: "Develop",
    icon: BracesIcon,
    name: "Developer",
    instructions:
      "Implement the requested change using the existing project patterns. Run relevant tests and report what changed and what remains unverified.",
    action: "Fix a bug",
    message: "Reproduce the problem, fix its cause and add a regression test.",
  },
  {
    label: "Review",
    icon: ScanSearchIcon,
    name: "Code reviewer",
    instructions:
      "Review changes for bugs, regressions and missing tests. Rank findings by impact and cite files and lines. Do not edit files.",
    action: "Review changes",
    message: "Review the current diff and identify the highest-risk changes first.",
  },
  {
    label: "Test",
    icon: FlaskConicalIcon,
    name: "Test engineer",
    instructions:
      "Verify the main flow, edge cases and failure paths. Reproduce failures and report the steps, expected result and actual result.",
    action: "Run regression checks",
    message: "Run the relevant regression tests and list any failures or gaps in coverage.",
  },
  {
    label: "Plan",
    icon: ClipboardListIcon,
    name: "Planner",
    instructions:
      "Clarify the goal and constraints. Break the work into ordered tasks with dependencies and acceptance criteria. Do not implement the plan.",
    action: "Break down a task",
    message: "Turn this task into a sequence of verifiable steps and flag unresolved decisions.",
  },
  {
    label: "Design",
    icon: PanelsTopLeftIcon,
    name: "UI designer",
    instructions:
      "Improve the interface using the project’s design system. Check hierarchy, keyboard access and mobile layouts in both themes.",
    action: "Check the layout",
    message:
      "Inspect the desktop and mobile layouts and propose specific fixes for usability issues.",
  },
  { label: "Custom", icon: FilePenLineIcon },
] as const;

const localizedPresetNames = {
  Develop: "开发工程师",
  Review: "代码审查员",
  Test: "测试工程师",
  Plan: "技术规划师",
  Design: "UI/UX 设计师",
} as const;

type AgentPreset = (typeof presets)[number]["label"] | TaskSpecialty;
type AgentProfile = Pick<TaskRole, "name" | "instructions" | "shortcuts">;
type AgentDraft = Omit<TaskRole, "runtimeMode"> & { runtimeMode: TaskRole["runtimeMode"] | null };

function isSpecialty(preset: AgentPreset): preset is TaskSpecialty {
  return Object.hasOwn(specialists, preset);
}

export function presetProfile(
  label: AgentPreset,
  roles: readonly TaskRole[],
  { t, language }: ReturnType<typeof useTranslation>,
): AgentProfile {
  const uniqueName = (base: string) => {
    const names = new Set(roles.map((role) => role.name.trim().toLowerCase()));
    let name = base;
    for (let i = 2; names.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    return name;
  };
  if (isSpecialty(label)) {
    const {
      [language]: { instructions, actions },
    } = specialists[label];
    return {
      name: uniqueName(specialistNames[label][language]),
      instructions,
      shortcuts: actions.map(([name, text]) => ({ id: randomUUID(), name, text })),
    };
  }
  const preset = presets.find((option) => option.label === label);
  if (!preset || preset.label === "Custom") return { name: "", instructions: "", shortcuts: [] };
  return {
    name: uniqueName(language === "zh" ? localizedPresetNames[preset.label] : t(preset.name)),
    instructions: t(preset.instructions),
    shortcuts: [{ id: randomUUID(), name: t(preset.action), text: t(preset.message) }],
  };
}

export function useAgentDraft(
  initial: TaskRole | null,
  roster: ReturnType<typeof useAgentOptions>,
  roles: readonly TaskRole[],
) {
  const translation = useTranslation();
  const [manual, setManual] = useState<AgentOverrides & { readonly concurrency?: number }>({});
  const [preset, setPreset] = useState<AgentPreset>("Develop");
  const [drafts, setDrafts] = useState(new Map<AgentPreset, AgentProfile>());
  const [draft, set] = useState<AgentDraft>(
    () =>
      initial ?? {
        id: randomUUID(),
        ...presetProfile(preset, roles, translation),
        model: roster.newAgentModel(),
        skills: "all",
        worktree: false,
        runtimeMode: null,
        concurrency: 1,
        budget: null,
      },
  );
  const patch = (change: Partial<TaskRole>) => {
    const { model, runtimeMode, fallbacks, concurrency } = change;
    const next = { ...draft, ...change };
    if (model !== undefined && next.fallbacks) {
      next.fallbacks = next.fallbacks.filter((item) => !sameModel(item, model ?? roster.preferred));
    }
    if (model !== undefined || runtimeMode || fallbacks || concurrency !== undefined) {
      setManual({
        ...manual,
        ...(model !== undefined ? { model } : {}),
        ...(runtimeMode ? { runtimeMode } : {}),
        ...((fallbacks || manual.fallbacks) && next.fallbacks ? { fallbacks: next.fallbacks } : {}),
        ...(concurrency !== undefined ? { concurrency } : {}),
      });
    }
    set(next);
  };
  const choose = (next: AgentPreset) => {
    if (next === preset) return;
    const { name, instructions, shortcuts } = draft;
    setDrafts(new Map(drafts).set(preset, { name, instructions, shortcuts }));
    const route = isSpecialty(next)
      ? specialistRoute(roster, next, manual)
      : { model: roster.newAgentModel(), runtimeMode: null, fallbacks: [], ...manual };
    set({
      ...draft,
      ...(drafts.get(next) ?? presetProfile(next, roles, translation)),
      ...route,
      concurrency: manual.concurrency ?? (isSpecialty(next) ? specialists[next].concurrency : 1),
    });
    setPreset(next);
  };
  return {
    draft: isSpecialty(preset) ? { ...draft, specialty: preset } : draft,
    patch,
    preset,
    choose,
  };
}

export function AgentPresets({
  selected,
  choose,
}: {
  selected: AgentPreset;
  choose: (preset: AgentPreset) => void;
}) {
  const { t } = useTranslation();
  const option = (id: AgentPreset, label: string, Icon: LucideIcon) => (
    <button
      type="button"
      key={id}
      aria-pressed={selected === id}
      onClick={() => choose(id)}
      className={cn(
        "flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1 py-2 text-sm font-medium wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent",
        selected === id
          ? "bg-primary/10 text-primary dark:bg-primary/25 dark:text-foreground"
          : "bg-muted/55 text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {selected === id ? (
        <CheckIcon className="size-4 shrink-0" />
      ) : (
        <Icon className="size-4 shrink-0" />
      )}
      {t(label)}
    </button>
  );
  return (
    <div role="group" aria-label={t("Agent presets")} className="grid min-w-0 gap-3">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {presets.map(({ label, icon }) => option(label, label, icon))}
      </div>
      <div className="grid min-w-0 gap-2">
        <span className="text-sm font-medium">{t("Team roles")}</span>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {TaskSpecialty.literals.map((id) =>
            option(id, specialists[id].title, specialists[id].icon),
          )}
        </div>
      </div>
    </div>
  );
}
