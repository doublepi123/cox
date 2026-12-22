import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { type EnvironmentContextRecord, resolveEnvironmentMachineKind } from "@t3tools/contracts";

import { useTranslation } from "../i18n";
import { useEnvironment } from "~/state/environments";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";

/**
 * Inline chip for a mentioned machine, in the composer and in sent messages. Prefers the
 * name this client knows the machine by, and draws it with its machine icon.
 */
export function EnvironmentContextChip(props: {
  record: Pick<EnvironmentContextRecord, "environmentId" | "label">;
  copyMarkdown?: string;
}) {
  const { t } = useTranslation();
  const environment = useEnvironment(props.record.environmentId);
  const label = environment?.label.trim() || props.record.label;
  return (
    <SharedTooltipTrigger
      render={
        <ContextChip
          kind="environment"
          tabIndex={0}
          aria-label={t("Machine, {label}", { label })}
          data-markdown-copy={props.copyMarkdown}
        >
          <EnvironmentMachineIcon
            kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
          />
          <ContextChipLabel>{label}</ContextChipLabel>
        </ContextChip>
      }
      side="top"
      label={<>{t(environment ? "Cox environment" : "Machine not in this app")}</>}
    />
  );
}
