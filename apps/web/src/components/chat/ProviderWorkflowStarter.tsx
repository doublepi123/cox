import type { ComposerWorkflow } from "@t3tools/contracts";
import { CheckIcon, NetworkIcon, WorkflowIcon, ZapIcon } from "lucide-react";

import { useTranslation } from "../../i18n";
import { toggleOmpWorkflow } from "./workflow-prompt";

const buttonClass =
  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary/40 aria-pressed:bg-primary/10 aria-pressed:text-primary disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:h-8 pointer-coarse:px-3";

const compactButtonClass =
  "group inline-flex min-h-11 min-w-0 max-w-full cursor-pointer items-center justify-center rounded-full bg-transparent p-0 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring active:opacity-60 disabled:cursor-not-allowed disabled:opacity-50";

const compactChipClass =
  "inline-flex min-h-7 max-w-full items-center justify-center gap-1.5 rounded-full border border-border/70 bg-transparent px-2.5 text-xs font-medium text-muted-foreground transition-colors duration-[140ms] group-aria-pressed:border-transparent group-aria-pressed:bg-foreground/[0.08] group-aria-pressed:text-foreground";

export function ProviderWorkflowStarter({
  provider,
  value,
  disabled,
  compactPhone = false,
  onChange,
}: {
  readonly provider: "omo" | "omp";
  readonly value: ComposerWorkflow | undefined;
  readonly disabled: boolean;
  readonly compactPhone?: boolean;
  readonly onChange: (value: ComposerWorkflow | undefined) => void;
}) {
  const { t } = useTranslation();
  const controls =
    provider === "omp"
      ? ([
          {
            id: "omp-orchestrate",
            label: t("Orchestrate"),
            icon: NetworkIcon,
            hint: t("Coordinate subagents with Oh My Pi's task tool in this thread"),
          },
          {
            id: "omp-workflowz",
            label: t("Workflowz"),
            icon: WorkflowIcon,
            hint: t("Use Oh My Pi's task and eval tools in this thread"),
          },
        ] as const)
      : ([
          {
            id: "omo-ulw",
            label: t("Ultrawork"),
            icon: ZapIcon,
            hint: t("Use OMO's Ultrawork mode in this thread"),
          },
          {
            id: "omo-parallel",
            label: t("Start a parallel workflow"),
            icon: WorkflowIcon,
            hint: t("Use OMO's parallel workflow in this thread"),
          },
        ] as const);
  return controls.map(({ id, label, icon, hint }) => {
    const selected = !disabled && (value === id || (provider === "omp" && value === "omp-both"));
    const Icon = !compactPhone && selected ? CheckIcon : icon;
    return (
      <button
        key={id}
        type="button"
        className={compactPhone ? compactButtonClass : buttonClass}
        disabled={disabled}
        aria-pressed={selected}
        title={disabled ? t("Workflow options do not apply to slash commands") : hint}
        onClick={() =>
          onChange(
            id === "omo-parallel" || id === "omo-ulw"
              ? selected
                ? undefined
                : id
              : toggleOmpWorkflow(value, id),
          )
        }
      >
        {compactPhone ? (
          <span className={compactChipClass}>
            <Icon aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="min-w-0">{label}</span>
            <CheckIcon
              aria-hidden="true"
              className="size-[13px] shrink-0 invisible group-aria-pressed:visible"
            />
          </span>
        ) : (
          <>
            <Icon aria-hidden="true" className="size-3.5 shrink-0" />
            {label}
          </>
        )}
      </button>
    );
  });
}
