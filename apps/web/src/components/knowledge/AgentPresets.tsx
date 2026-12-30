import type { TaskRole } from "@t3tools/contracts";
import {
  BracesIcon,
  ClipboardListIcon,
  FilePenLineIcon,
  FlaskConicalIcon,
  PanelsTopLeftIcon,
  ScanSearchIcon,
} from "lucide-react";
import { useTranslation } from "~/i18n";
import { cn, randomUUID } from "~/lib/utils";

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

export type AgentPreset = (typeof presets)[number]["label"];
export type AgentProfile = Pick<TaskRole, "name" | "instructions" | "shortcuts">;

export function presetProfile(
  label: AgentPreset,
  roles: readonly TaskRole[],
  t: ReturnType<typeof useTranslation>["t"],
): AgentProfile {
  const preset = presets.find((option) => option.label === label);
  if (!preset || preset.label === "Custom") return { name: "", instructions: "", shortcuts: [] };
  const base = t(preset.name);
  const names = new Set(roles.map((role) => role.name.trim().toLowerCase()));
  let name = base;
  for (let i = 2; names.has(name.toLowerCase()); i++) name = `${base} ${i}`;
  return {
    name,
    instructions: t(preset.instructions),
    shortcuts: [{ id: randomUUID(), name: t(preset.action), text: t(preset.message) }],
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
  return (
    <div
      role="group"
      aria-label={t("Agent presets")}
      className="grid grid-cols-3 gap-2 sm:grid-cols-6"
    >
      {presets.map(({ label, icon: Icon }) => (
        <button
          type="button"
          key={label}
          aria-pressed={selected === label}
          onClick={() => choose(label)}
          className={cn(
            "flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1 py-2 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-col sm:gap-2 sm:py-3",
            selected === label
              ? "bg-primary/10 text-primary dark:bg-primary/25 dark:text-foreground"
              : "bg-muted/55 text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <Icon className="size-4 shrink-0 sm:size-5" />
          {t(label)}
        </button>
      ))}
    </div>
  );
}
