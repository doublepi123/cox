import { CopyIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";
import { OmpSubheading, OmpVersionGateNote } from "./OmpSettingControls";
import { OMP_SELECT_CLASS_NAME } from "./OmpRoleRow";
import { withoutOmpKey, type OmpModelPreset } from "./ompSettings.logic";

const PRESET_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function uniqueCopyName(name: string, presets: Record<string, OmpModelPreset>): string {
  const base = `${name}-copy`;
  let candidate = base;
  let suffix = 2;
  while (Object.hasOwn(presets, candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function PresetCard({
  name,
  preset,
  presets,
  roleModels,
  disabled,
  onChange,
  onDuplicate,
  onRename,
  onDelete,
}: {
  readonly name: string;
  readonly preset: OmpModelPreset;
  readonly presets: Record<string, OmpModelPreset>;
  readonly roleModels: Record<string, string>;
  readonly disabled: boolean;
  readonly onChange: (preset: OmpModelPreset) => void;
  readonly onDuplicate: () => void;
  readonly onRename: (name: string) => void;
  readonly onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [nameDraft, setNameDraft] = useState(name);
  const trimmed = nameDraft.trim();
  const validName = Boolean(trimmed) && (trimmed === name || !Object.hasOwn(presets, trimmed));
  const levels = PRESET_THINKING_LEVELS.includes(
    preset.defaultThinkingLevel as (typeof PRESET_THINKING_LEVELS)[number],
  )
    ? PRESET_THINKING_LEVELS
    : [...PRESET_THINKING_LEVELS, preset.defaultThinkingLevel ?? ""].filter(Boolean);
  return (
    <section
      className="grid min-w-0 gap-3 rounded-lg border border-border/60 bg-muted/15 p-3"
      aria-label={name}
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h5 className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{name}</h5>
          <p className="text-xs text-muted-foreground">
            {t("{count} role models saved in this preset", {
              count: Object.keys(preset.modelRoles).length,
            })}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="xs" variant="ghost-muted" disabled={disabled} onClick={onDuplicate}>
            <CopyIcon aria-hidden />
            {t("Duplicate")}
          </Button>
          <Button size="xs" variant="ghost-destructive" disabled={disabled} onClick={onDelete}>
            <Trash2Icon aria-hidden />
            {t("Delete")}
          </Button>
        </div>
      </div>
      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <label className="min-w-0">
          <span className="sr-only">{t("Preset name for {name}", { name })}</span>
          <Input
            size="sm"
            value={nameDraft}
            aria-label={t("Preset name for {name}", { name })}
            aria-invalid={!validName || undefined}
            disabled={disabled}
            onChange={(event) => setNameDraft(event.target.value)}
          />
        </label>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || !validName || trimmed === name}
          onClick={() => onRename(trimmed)}
        >
          {t("Rename")}
        </Button>
      </div>
      {!validName ? (
        <p role="alert" className="text-xs text-destructive">
          {t("Enter a unique, non-empty preset name.")}
        </p>
      ) : null}
      <label className="grid min-w-0 gap-1.5 text-xs text-muted-foreground">
        {t("Default thinking strength")}
        <select
          aria-label={t("Default thinking strength for {name}", { name })}
          className={OMP_SELECT_CLASS_NAME}
          value={preset.defaultThinkingLevel ?? ""}
          disabled={disabled}
          onChange={(event) =>
            onChange({
              ...preset,
              defaultThinkingLevel: event.target.value || undefined,
            })
          }
        >
          <option value="">{t("Inherit")}</option>
          {levels.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
      </label>
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onChange({ ...preset, modelRoles: { ...roleModels } })}
        >
          {t("Update from current role models")}
        </Button>
      </div>
    </section>
  );
}

export function OmpPresetEditor({
  presets,
  defaultPreset,
  roleModels,
  disabled,
  defaultDisabled,
  defaultVersionGate,
  onPresetsChange,
  onDefaultChange,
}: {
  readonly presets: Record<string, OmpModelPreset>;
  readonly defaultPreset: string | undefined;
  readonly roleModels: Record<string, string>;
  readonly disabled: boolean;
  readonly defaultDisabled: boolean;
  readonly defaultVersionGate: string | undefined;
  readonly onPresetsChange: (next: Record<string, OmpModelPreset>) => void;
  readonly onDefaultChange: (next: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const [newName, setNewName] = useState("");
  const trimmed = newName.trim();
  const validNewName = Boolean(trimmed) && !Object.hasOwn(presets, trimmed);
  const updatePreset = (name: string, preset: OmpModelPreset) =>
    onPresetsChange({ ...presets, [name]: preset });
  return (
    <div className="grid min-w-0 gap-3">
      <OmpSubheading
        title={t("Model presets")}
        description={t(
          "Save groups of role assignments, then choose which preset Oh My Pi uses by default.",
        )}
      />
      {defaultVersionGate ? <OmpVersionGateNote minimum={defaultVersionGate} /> : null}
      <SettingsRow
        title={t("Default preset")}
        description={t("Leave inherited to let Oh My Pi choose its own preset.")}
        control={
          <select
            aria-label={t("Default preset")}
            className={OMP_SELECT_CLASS_NAME}
            value={defaultPreset ?? ""}
            disabled={defaultDisabled}
            onChange={(event) => onDefaultChange(event.target.value || undefined)}
          >
            <option value="">{t("Inherit")}</option>
            {defaultPreset && !Object.hasOwn(presets, defaultPreset) ? (
              <option value={defaultPreset}>
                {t("Missing preset: {name}", { name: defaultPreset })}
              </option>
            ) : null}
            {Object.keys(presets).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        }
      />
      {defaultPreset && !Object.hasOwn(presets, defaultPreset) ? (
        <p className="text-xs text-warning">{t("The selected preset no longer exists.")}</p>
      ) : null}
      {Object.entries(presets).map(([name, preset]) => (
        <PresetCard
          key={name}
          name={name}
          preset={preset}
          presets={presets}
          roleModels={roleModels}
          disabled={disabled}
          onChange={(next) => updatePreset(name, next)}
          onDuplicate={() => {
            const copyName = uniqueCopyName(name, presets);
            onPresetsChange({
              ...presets,
              [copyName]: { ...preset, modelRoles: { ...preset.modelRoles } },
            });
          }}
          onRename={(nextName) => {
            const next = { ...presets, [nextName]: preset };
            delete next[name];
            onPresetsChange(next);
            if (!defaultDisabled && defaultPreset === name) onDefaultChange(nextName);
          }}
          onDelete={() => {
            onPresetsChange(withoutOmpKey(presets, name));
            if (!defaultDisabled && defaultPreset === name) onDefaultChange(undefined);
          }}
        />
      ))}
      <div className="flex min-w-0 gap-2">
        <label className="min-w-0 flex-1">
          <span className="sr-only">{t("New preset name")}</span>
          <Input
            size="lg"
            value={newName}
            aria-label={t("New preset name")}
            placeholder={t("Preset name")}
            disabled={disabled}
            onChange={(event) => setNewName(event.target.value)}
          />
        </label>
        <Button
          size="xl"
          variant="outline"
          disabled={disabled || !validNewName}
          onClick={() => {
            if (!validNewName) return;
            onPresetsChange({
              ...presets,
              [trimmed]: { modelRoles: { ...roleModels } },
            });
            setNewName("");
          }}
        >
          <PlusIcon aria-hidden />
          {t("Create preset")}
        </Button>
      </div>
      {newName && !validNewName ? (
        <p role="alert" className="text-xs text-destructive">
          {t("Enter a unique, non-empty preset name.")}
        </p>
      ) : null}
    </div>
  );
}
