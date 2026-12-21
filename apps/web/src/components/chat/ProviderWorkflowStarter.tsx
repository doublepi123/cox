import type { ComposerWorkflow } from "@t3tools/contracts";
import { CheckIcon, NetworkIcon, WorkflowIcon } from "lucide-react";

import { useTranslation } from "../../i18n";
import { toggleOmpWorkflow } from "./workflow-prompt";

const buttonClass =
  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary/40 aria-pressed:bg-primary/10 aria-pressed:text-primary disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:h-8 pointer-coarse:px-3";

export function ProviderWorkflowStarter({
  provider,
  value,
  disabled,
  onChange,
}: {
  readonly provider: "omo" | "omp";
  readonly value: ComposerWorkflow | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: ComposerWorkflow | undefined) => void;
}) {
  const { t } = useTranslation();
  const controls =
    provider === "omp"
      ? ([
          {
            id: "omp-orchestrate",
            label: "Orchestrate",
            icon: NetworkIcon,
            hint: t("Coordinate subagents with Oh My Pi's task tool for this message"),
          },
          {
            id: "omp-workflowz",
            label: "Workflowz",
            icon: WorkflowIcon,
            hint: t("Use Oh My Pi's task and eval tools for this message"),
          },
        ] as const)
      : ([
          {
            id: "omo-parallel",
            label: t("Start a parallel workflow"),
            icon: WorkflowIcon,
            hint: t("Use OMO's parallel workflow for this message"),
          },
        ] as const);
  return controls.map(({ id, label, icon, hint }) => {
    const selected = !disabled && (value === id || (provider === "omp" && value === "omp-both"));
    const Icon = selected ? CheckIcon : icon;
    return (
      <button
        key={id}
        type="button"
        className={buttonClass}
        disabled={disabled}
        aria-pressed={selected}
        title={disabled ? t("Workflow options do not apply to slash commands") : hint}
        onClick={() =>
          onChange(
            id === "omo-parallel" ? (selected ? undefined : id) : toggleOmpWorkflow(value, id),
          )
        }
      >
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {label}
      </button>
    );
  });
}
