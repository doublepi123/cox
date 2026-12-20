import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { SettingsRow } from "./settingsLayout";
import { ompBooleanFromTriState, ompTriState, type OmpTriState } from "./ompSettings.logic";
import { OMP_SELECT_CLASS_NAME as selectClassName } from "./OmpRoleRow";

export function OmpGroup({
  title,
  description,
  summary,
  attention,
  action,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly summary: string;
  readonly attention?: boolean | undefined;
  readonly action?: ReactNode | undefined;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const show = open || attention === true;
  return (
    <SettingsRow
      title={title}
      description={description}
      status={
        <span className={attention ? "text-destructive" : undefined} data-omp-group-summary={title}>
          {summary}
        </span>
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {action}
          <Button
            size="sm-touch"
            variant="outline"
            aria-label={t("Toggle {group}", { group: title })}
            aria-expanded={show}
            disabled={attention}
            onClick={() => setOpen(!show)}
          >
            {show ? t("Collapse") : t("Expand")}
            <ChevronDownIcon className={show ? "rotate-180" : undefined} aria-hidden />
          </Button>
        </div>
      }
    >
      {show ? <div className="min-w-0 space-y-4 pb-3 pt-2">{children}</div> : null}
    </SettingsRow>
  );
}

export function OmpTriStateSelect({
  label,
  value,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onChange: (value: boolean | undefined) => void;
}) {
  const { t } = useTranslation();
  return (
    <select
      aria-label={label}
      className={selectClassName}
      value={ompTriState(value)}
      disabled={disabled}
      onChange={(event) => onChange(ompBooleanFromTriState(event.target.value as OmpTriState))}
    >
      <option value="inherit">{t("Inherit")}</option>
      <option value="on">{t("On")}</option>
      <option value="off">{t("Off")}</option>
    </select>
  );
}

export function OmpOptionalNumber({
  label,
  value,
  min = 0,
  max,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly disabled?: boolean | undefined;
  readonly onChange: (value: number | undefined) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="w-full min-w-0 @min-[32rem]/settings-row:w-36">
      <NumberField
        value={value ?? null}
        min={min}
        {...(max === undefined ? {} : { max })}
        step={1}
        size="sm"
        disabled={disabled}
        onValueChange={(next) => onChange(next === null ? undefined : Math.trunc(next))}
      >
        <NumberFieldGroup>
          <NumberFieldInput aria-label={label} placeholder={t("Inherit")} />
        </NumberFieldGroup>
      </NumberField>
    </div>
  );
}

export function OmpVersionGateNote({ minimum }: { readonly minimum: string }) {
  const { t } = useTranslation();
  return (
    <p className="rounded-md border border-warning/25 bg-warning-surface/50 px-2.5 py-2 text-xs text-warning-foreground">
      {t("Requires Oh My Pi {version} or newer. Upgrade Oh My Pi to edit this setting.", {
        version: minimum,
      })}
    </p>
  );
}

export function OmpSubheading({
  title,
  description,
}: {
  readonly title: string;
  readonly description?: string | undefined;
}) {
  return (
    <div className="grid gap-0.5 pt-1">
      <h4 className="text-sm font-medium text-foreground">{title}</h4>
      {description ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}
