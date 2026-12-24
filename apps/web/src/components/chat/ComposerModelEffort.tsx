import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import {
  buildTraitsTriggerDisplay,
  getDescriptorStringValue,
  REASONING_SELECT_DESCRIPTOR_IDS,
  selectableProviderOptionChoices,
  serviceTierSpeed,
} from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor, RuntimeMode } from "@t3tools/contracts";
import { isOmpSessionOption } from "@t3tools/shared/model";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { CheckIcon, ChevronRightIcon, ChevronUpIcon, WorkflowIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, use, useRef, useState } from "react";

import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { cn } from "~/lib/utils";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";

import type { ComposerControlSize } from "./ComposerControl";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";
import { composerFloatingLayerProps, focusCheckedPermission } from "./composerEventScope";
import { EffortGlyph, FastBolt, resolveEffortGlyph } from "./EffortGlyph";
import { DockedPickerContext } from "./ProviderModelPicker";
import {
  getTraitsSectionVisibility,
  type TraitsSelectionInput,
  ULTRATHINK_IN_BODY_NOTE,
  useTraitsSelection,
} from "./TraitsPicker";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: "boolean" }>;

/** Codex service tiers and Claude's Fast mode share the footer's speed control. */
function splitSpeed(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const speedSelect = selects.find((descriptor) => descriptor.id === "serviceTier") ?? null;
  const fastToggle = toggles.find((descriptor) => descriptor.id === "fastMode") ?? null;
  const ultracodeToggle = toggles.find((descriptor) => descriptor.id === "ultracode") ?? null;
  return {
    speedSelect,
    fastToggle,
    ultracodeToggle,
    columnSelects: selects.filter((descriptor) => descriptor !== speedSelect),
    columnToggles: toggles.filter(
      (descriptor) => descriptor !== fastToggle && descriptor !== ultracodeToggle,
    ),
  };
}

type ColumnControl =
  | { kind: "select"; descriptor: SelectDescriptor }
  | { kind: "boolean"; descriptor: BooleanDescriptor };

/**
 * The column lists the model's reasoning control first, under the header that names it, then
 * its other options.
 */
function columnControls(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const { columnSelects, columnToggles } = splitSpeed(selects, toggles);
  const controls: ReadonlyArray<ColumnControl> = [
    ...columnSelects.map((descriptor) => ({ kind: "select" as const, descriptor })),
    ...columnToggles.map((descriptor) => ({ kind: "boolean" as const, descriptor })),
  ];
  const effort =
    controls.find((control) => REASONING_SELECT_DESCRIPTOR_IDS.has(control.descriptor.id)) ?? null;
  return { effort, others: controls.filter((control) => control !== effort) };
}

/**
 * What the model trigger shows after the model name: the effort word (or bars, per the
 * Appearance setting), a bolt for Fast, and other traits such as a context window.
 */
export function describeComposerEffort(
  traits: TraitsSelectionInput | null,
  effortDisplay: EffortDisplay,
  size: ComposerControlSize,
): { suffix: ReactNode; detail: string | null } {
  if (!traits) return { suffix: null, detail: null };
  const visibility = getTraitsSectionVisibility(traits);
  if (!visibility.hasAnyControls) return { suffix: null, detail: null };
  const modelSelection =
    traits.instanceId && traits.model
      ? { instanceId: traits.instanceId, model: traits.model, options: traits.modelOptions ?? [] }
      : null;
  const primary = visibility.primarySelectDescriptor;
  const display = buildTraitsTriggerDisplay({
    provider: traits.provider,
    descriptors: visibility.descriptors,
    primarySelectDescriptorId: primary?.id ?? null,
    ultrathinkPromptControlled: visibility.ultrathinkPromptControlled,
    modelSelection,
    reportedModelSelection: traits.reportedModelSelection,
  });
  const glyph =
    primary && REASONING_SELECT_DESCRIPTOR_IDS.has(primary.id)
      ? resolveEffortGlyph(
          primary,
          visibility.ultrathinkPromptControlled
            ? "ultrathink"
            : getDescriptorStringValue(primary, modelSelection, traits.reportedModelSelection),
        )
      : null;
  // Without a reasoning select the whole label is the word; it already names speed and the rest.
  // Workflow levels such as Ultracode always show their name; the setting names every level.
  const wordLabel = glyph
    ? (glyph.special ?? (effortDisplay === "label" ? glyph.label : null))
    : display.label;
  const word = wordLabel === null ? null : translateCurrent(wordLabel);
  return {
    detail: translateCurrent(display.label),
    suffix: (
      <span
        data-composer-effort-suffix
        className={cn(
          "flex shrink-0 items-center gap-1.5 text-muted-foreground group-hover/model-trigger:text-foreground group-data-pressed/model-trigger:text-foreground group-data-popup-open/model-trigger:text-foreground",
          // A word space after the model name: the regular trigger's gap is wider than one.
          size === "sm" && "-ms-0.5",
        )}
      >
        {word !== null ? (
          <span data-composer-control-label>{word}</span>
        ) : glyph ? (
          <EffortGlyph count={glyph.count} filled={glyph.filled} size={size} />
        ) : null}
        {glyph && display.speedIcon ? <FastBolt ultra={display.speedIcon === "ultrafast"} /> : null}
        {display.ultracode ? <WorkflowIcon aria-hidden="true" className="size-3" /> : null}
        {glyph && display.otherLabels.length > 0 ? (
          <span
            // A label, so icon-only footers drop it; compacted rows drop it before the model.
            data-composer-control-label
            data-composer-secondary-trait
            className="max-w-24 truncate text-xs"
          >
            {display.otherLabels.map((label) => translateCurrent(label)).join(" · ")}
          </span>
        ) : null}
      </span>
    ),
  };
}

const COLUMN_ROW =
  "flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 max-sm:h-9 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:cursor-not-allowed disabled:opacity-64";
const COLUMN_LABEL = "px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs";

const SHEET_SEGMENT =
  "relative flex h-10 min-w-fit flex-auto basis-0 cursor-pointer items-center justify-center gap-1 rounded-[0.625rem] px-2.5 text-[0.8125rem] whitespace-nowrap text-muted-foreground outline-none transition-[background-color,color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50 aria-checked:bg-popover aria-checked:font-medium aria-checked:text-foreground aria-checked:shadow-[0_1px_2px_rgb(0_0_0/0.18),0_0_0_1px_color-mix(in_srgb,var(--foreground)_8%,transparent)] data-checked:bg-popover data-checked:font-medium data-checked:text-foreground data-checked:shadow-[0_1px_2px_rgb(0_0_0/0.18),0_0_0_1px_color-mix(in_srgb,var(--foreground)_8%,transparent)] not-aria-checked:not-data-checked:not-disabled:active:bg-foreground/[0.06] dark:aria-checked:bg-foreground/[0.13] dark:data-checked:bg-foreground/[0.13]";
const SHEET_TRACK =
  "flex gap-1 overflow-x-auto overscroll-x-contain rounded-xl bg-input/48 p-1 [scrollbar-width:none] dark:bg-input/40 [&::-webkit-scrollbar]:hidden";

/** One choice of a sheet's segmented control. It keeps the column row's radio contract. */
function SegmentRow(props: {
  label: string;
  selected: boolean;
  isDefault?: boolean | undefined;
  disabled?: boolean;
  level: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.selected}
      aria-description={props.isDefault ? t("Default") : undefined}
      disabled={props.disabled}
      data-effort-row
      data-effort-level={props.level ? props.label : undefined}
      data-effort-default={props.isDefault || undefined}
      tabIndex={props.selected ? 0 : -1}
      className={SHEET_SEGMENT}
      onClick={props.onPick}
    >
      {props.label}
      {props.isDefault ? (
        <span
          aria-hidden="true"
          className="absolute top-1.5 right-1.5 size-1 rounded-full bg-muted-foreground/60"
        />
      ) : null}
    </button>
  );
}

function ColumnRow(props: {
  label: string;
  /** Shown on hover; the column is too narrow to print it under the label. */
  description?: string | undefined;
  selected: boolean;
  isDefault?: boolean | undefined;
  disabled?: boolean;
  /** A level of the reasoning control, where focus lands after a model pick. */
  level: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const rowProps = {
    type: "button",
    role: "radio",
    "aria-checked": props.selected,
    disabled: props.disabled,
    "data-effort-row": true,
    "data-effort-level": props.level ? props.label : undefined,
    // The reasoning control holds the column's one tab stop; Up and Down move between rows.
    tabIndex: props.selected && props.level ? 0 : -1,
    className: COLUMN_ROW,
    onClick: props.onPick,
  } as const;
  const content = (
    <>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.selected ? (
        <CheckIcon aria-hidden="true" className="size-3.5" />
      ) : props.isDefault ? (
        <span className="text-muted-foreground/70 text-xs">{t("Default")}</span>
      ) : null}
    </>
  );
  if (!props.description) return <button {...rowProps}>{content}</button>;
  return (
    <SharedTooltipTrigger
      render={<button {...rowProps} />}
      side="right"
      label={
        <>
          <div className="max-w-56">{props.description}</div>
        </>
      }
    >
      {content}
    </SharedTooltipTrigger>
  );
}

function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
  if (
    !arrow &&
    (event.key.length !== 1 ||
      event.key.trim() === "" ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing)
  )
    return;
  // An option's side menu is a React child here, but it moves through its own items.
  if (!event.currentTarget.contains(event.target as Node)) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-effort-row]:not(:disabled)"),
  );
  const index = rows.findIndex((row) => row === event.currentTarget.ownerDocument.activeElement);
  const nextLevel = (key: string) =>
    [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
      row.dataset.effortLevel?.toLowerCase().startsWith(key.toLowerCase()),
    );
  // The typed letter goes first, so a translated level is found by its own first letter.
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))]
    : (nextLevel(event.key) ?? nextLevel(surfaceShortcutKey(event.nativeEvent) ?? event.key));
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
  next.scrollIntoView({ block: "nearest" });
}

function SessionOptionsNote() {
  const { t } = useTranslation();
  return (
    <p className="px-2 py-1.5 text-pretty text-muted-foreground text-xs">
      {t(
        "Session only. Advisor and long context may cost more. Changing long context or automatic compaction reopens this conversation in Oh My Pi.",
      )}
    </p>
  );
}

function SheetSessionOptions(props: {
  descriptors: ReadonlyArray<SelectDescriptor>;
  traits: TraitsSelection;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  let summary = "";
  if (!expanded) {
    for (const descriptor of props.descriptors) {
      const value = props.traits.selectValue(descriptor);
      if (value !== "on" && value !== "off") continue;
      if (summary) summary += " · ";
      summary += t("{label}: {value}", {
        label: t(descriptor.label),
        value: value === "on" ? t("On") : t("Off"),
      });
    }
  }
  return (
    <div className="shrink-0">
      <button
        type="button"
        data-effort-row
        aria-expanded={expanded}
        className="sticky top-0 z-10 flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg bg-popover px-1 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="shrink-0 font-medium">{t("Session options")}</span>
        <span className="ms-auto truncate text-muted-foreground text-xs">{summary}</span>
        <ChevronRightIcon
          aria-hidden="true"
          className={cn("size-4 shrink-0 text-muted-foreground", expanded && "rotate-90")}
        />
      </button>
      {expanded ? (
        <div className="flex flex-col gap-1">
          {props.descriptors.map((descriptor) => {
            const label = t(descriptor.label);
            const value = props.traits.selectValue(descriptor);
            return (
              <div key={descriptor.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-[42%] max-w-full px-1 text-muted-foreground text-xs [overflow-wrap:anywhere]">
                  {label}
                </span>
                <div
                  role="radiogroup"
                  aria-label={label}
                  className={cn(SHEET_TRACK, "flex-1 basis-42 p-0.5")}
                >
                  {selectableProviderOptionChoices(descriptor).map((option) => (
                    <SegmentRow
                      key={option.id}
                      label={t(option.label)}
                      selected={option.id === value}
                      isDefault={option.isDefault}
                      level={false}
                      onPick={() => props.traits.changeSelect(descriptor, option.id)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
          <SessionOptionsNote />
        </div>
      ) : null}
    </div>
  );
}

function EffortLevels(props: { traits: TraitsSelectionInput; layout: "popover" | "sheet" }) {
  const { t } = useTranslation();
  const traits = useTraitsSelection(props.traits);
  const sheet = props.layout === "sheet";
  const { effort, others } = columnControls(traits.selectDescriptors, traits.booleanDescriptors);
  const hasSessionOptions =
    props.traits.provider === "omp" &&
    others.some(({ descriptor }) => isOmpSessionOption(descriptor.id));
  if (traits.modelIsUnavailable) {
    return (
      <>
        {traits.descriptors.map((descriptor) => {
          const value = traits.currentLabel(descriptor);
          return value ? (
            <div key={descriptor.id}>
              <div className={COLUMN_LABEL}>{t(descriptor.label)}</div>
              <div className="px-2 pb-1.5 text-muted-foreground/80 text-xs">{t(value)}</div>
            </div>
          ) : null;
        })}
      </>
    );
  }
  if (!effort && others.length === 0) return <NoEffortRow />;
  const renderSegments = (control: ColumnControl) => {
    const isEffort = control === effort;
    const { descriptor } = control;
    const locked =
      control.kind === "select" &&
      descriptor.id === traits.primarySelectDescriptor?.id &&
      traits.ultrathinkInBodyText;
    const choices =
      control.kind === "boolean"
        ? ([true, false] as const).map((value) => ({
            key: String(value),
            label: value ? t("On") : t("Off"),
            selected: (control.descriptor.currentValue === true) === value,
            isDefault: false,
            onPick: () => traits.changeBoolean(descriptor.id, value),
          }))
        : selectableProviderOptionChoices(control.descriptor).map((option) => ({
            key: option.id,
            label: t(option.label),
            selected: option.id === traits.selectValue(control.descriptor),
            isDefault: option.isDefault,
            onPick: () => traits.changeSelect(control.descriptor, option.id),
          }));
    const selected = choices.find((choice) => choice.selected);
    const label =
      isEffort &&
      props.traits.provider === "omp" &&
      descriptor.id === "thinking" &&
      descriptor.label === "Thinking"
        ? t("Reasoning effort")
        : t(descriptor.label);
    return (
      <div key={descriptor.id} className="flex flex-col gap-1.5">
        <div className="flex items-baseline gap-2 px-0.5 text-xs">
          <span className="font-medium text-muted-foreground">{label}</span>
          {selected?.isDefault ? (
            <span className="ms-auto text-muted-foreground/70">{t("Default")}</span>
          ) : null}
        </div>
        {locked ? (
          <div className="px-0.5 text-muted-foreground/80 text-xs">{ULTRATHINK_IN_BODY_NOTE}</div>
        ) : null}
        <div role="radiogroup" aria-label={label} className={SHEET_TRACK}>
          {choices.map((choice) => (
            <SegmentRow
              key={choice.key}
              label={choice.label}
              selected={choice.selected}
              isDefault={choice.isDefault}
              disabled={Boolean(locked)}
              level={isEffort}
              onPick={choice.onPick}
            />
          ))}
        </div>
      </div>
    );
  };
  if (sheet) {
    return (
      <>
        {effort ? renderSegments(effort) : null}
        {others.map((control) =>
          hasSessionOptions && isOmpSessionOption(control.descriptor.id)
            ? null
            : renderSegments(control),
        )}
        {hasSessionOptions ? (
          <SheetSessionOptions
            descriptors={traits.selectDescriptors.filter(({ id }) => isOmpSessionOption(id))}
            traits={traits}
          />
        ) : null}
      </>
    );
  }
  const renderControl = (control: ColumnControl, tabStop = false) => {
    const isEffort = control === effort;
    if (control.kind === "select" && !isEffort) {
      return (
        <OptionMenuRow
          key={control.descriptor.id}
          descriptor={control.descriptor}
          traits={traits}
          tabStop={tabStop}
        />
      );
    }
    const { descriptor } = control;
    if (control.kind === "boolean") {
      return (
        <div
          key={descriptor.id}
          role="radiogroup"
          aria-label={t(descriptor.label)}
          className="flex flex-col gap-0.5 max-sm:gap-0"
        >
          {isEffort ? null : <div className={COLUMN_LABEL}>{t(descriptor.label)}</div>}
          {([true, false] as const).map((value) => (
            <ColumnRow
              key={String(value)}
              label={value ? t("On") : t("Off")}
              selected={(control.descriptor.currentValue === true) === value}
              level={isEffort}
              onPick={() => traits.changeBoolean(descriptor.id, value)}
            />
          ))}
        </div>
      );
    }
    const selectDescriptor = control.descriptor;
    const locked =
      selectDescriptor.id === traits.primarySelectDescriptor?.id && traits.ultrathinkInBodyText;
    const value = traits.selectValue(selectDescriptor);
    return (
      <div
        key={descriptor.id}
        role="radiogroup"
        aria-label={t(selectDescriptor.label)}
        className="flex flex-col gap-0.5 max-sm:gap-0"
      >
        {isEffort ? null : <div className={COLUMN_LABEL}>{t(selectDescriptor.label)}</div>}
        {locked ? (
          <div className="px-2 pb-1.5 text-muted-foreground/80 text-xs">
            {ULTRATHINK_IN_BODY_NOTE}
          </div>
        ) : null}
        {selectableProviderOptionChoices(selectDescriptor).map((option) => (
          <ColumnRow
            key={option.id}
            label={t(option.label)}
            selected={option.id === value}
            description={option.description}
            isDefault={option.isDefault}
            disabled={locked}
            level={isEffort}
            onPick={() => traits.changeSelect(control.descriptor, option.id)}
          />
        ))}
      </div>
    );
  };
  return (
    <>
      {effort ? renderControl(effort) : null}
      {others.map((control, index) => renderControl(control, !effort && index === 0))}
      {hasSessionOptions ? <SessionOptionsNote /> : null}
    </>
  );
}

type TraitsSelection = ReturnType<typeof useTraitsSelection>;

function OptionMenuRow({
  descriptor,
  traits,
  tabStop,
}: {
  readonly descriptor: SelectDescriptor;
  readonly traits: TraitsSelection;
  readonly tabStop: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const choices = selectableProviderOptionChoices(descriptor);
  const value = traits.selectValue(descriptor);
  const current = choices.find((choice) => choice.id === value)?.label ?? "";
  const currentLabel = current ? t(current) : "";
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  return (
    <Menu
      open={open}
      modal={false}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const checked = popupRef.current?.querySelector<HTMLElement>(
          '[role="menuitemradio"][aria-checked="true"]',
        );
        checked?.focus({ preventScroll: true });
        checked?.scrollIntoView({ block: "nearest" });
      }}
    >
      <MenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            data-effort-row
            tabIndex={tabStop ? 0 : -1}
            aria-label={t("{label}: {value}", {
              label: t(descriptor.label),
              value: currentLabel,
            })}
            className={cn(COLUMN_ROW, "h-auto py-1 data-popup-open:bg-foreground/[0.09]")}
            onKeyDown={(event) => {
              if (event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              setOpen(true);
            }}
          />
        }
      >
        <span className="flex min-w-0 flex-1 flex-col text-left">
          <span className="truncate text-muted-foreground text-xs">{t(descriptor.label)}</span>
          <span className="truncate">{currentLabel}</span>
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className="-me-1 size-3.5 shrink-0 text-muted-foreground"
        />
      </MenuTrigger>
      <MenuPopup
        ref={popupRef}
        side="right"
        align="start"
        sideOffset={6}
        collisionAvoidance={{ fallbackAxisSide: "end" }}
        data-model-picker-option-menu
        {...composerFloatingLayerProps}
        onBlur={(event) => {
          const container = event.currentTarget.parentElement ?? event.currentTarget;
          if (
            event.relatedTarget instanceof Node &&
            !container.contains(event.relatedTarget) &&
            !triggerRef.current?.contains(event.relatedTarget)
          ) {
            setOpen(false);
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft") return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
      >
        <MenuRadioGroup
          aria-label={t(descriptor.label)}
          value={value}
          onValueChange={(next: string) => {
            if (next !== value) traits.changeSelect(descriptor, next);
          }}
        >
          {choices.map((choice) => (
            <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
              <span className="flex items-center gap-3">
                <span dir="auto" className="min-w-0 flex-1 truncate">
                  {t(choice.label)}
                </span>
                {choice.isDefault ? (
                  <span className="text-muted-foreground text-xs">{t("Default")}</span>
                ) : null}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function NoEffortRow() {
  const { t: translateUi } = useTranslation();
  const picker = use(DockedPickerContext);
  return (
    <>
      {picker.modelName && picker.modelName !== picker.modelLabel ? (
        <p className="px-2 py-1.5 text-foreground text-sm [overflow-wrap:anywhere]">
          {picker.modelName}
        </p>
      ) : null}
      <div className="flex h-8 items-center px-2 text-muted-foreground text-sm">
        {translateUi("No effort levels")}
      </div>
    </>
  );
}

/** The model picker's effort column: the selected model's levels and its other options. */
export function ComposerEffortColumn(props: { traits: TraitsSelectionInput | null }) {
  const { t } = useTranslation();
  const picker = use(DockedPickerContext);
  if (picker.layout === "sheet") {
    return (
      <div
        className={cn(
          "flex flex-col gap-3 px-4 pt-3 pb-1",
          props.traits?.provider === "omp" &&
            "max-h-[36dvh] overflow-y-auto overscroll-contain has-[[aria-expanded]]:gap-1 has-[[aria-expanded=true]]:max-h-[clamp(9rem,85dvh-20rem-var(--workspace-safe-bottom),50dvh)] has-[[aria-expanded=true]]:scroll-pt-11",
        )}
      >
        {props.traits ? <EffortLevels traits={props.traits} layout="sheet" /> : <NoEffortRow />}
      </div>
    );
  }
  const visibility = props.traits ? getTraitsSectionVisibility(props.traits) : null;
  const effort =
    props.traits && visibility
      ? columnControls(visibility.selectDescriptors, visibility.booleanDescriptors).effort
      : null;
  return (
    <>
      {/* Matches the search row's box, so one rule runs across the top of the popup. */}
      <div className="shrink-0 px-3 pt-2.5 max-sm:pt-1.5">
        <div className="flex h-8.25 -translate-y-px items-center gap-2 border-b border-border/70 pb-1.5 text-sm max-sm:h-7 max-sm:pb-1">
          <span dir="auto" className="max-w-2/3 shrink-0 truncate text-muted-foreground">
            {effort ? t(effort.descriptor.label) : t("Effort")}
          </span>
          {visibility?.modelIsUnavailable ? null : (
            <span
              className="ms-auto min-w-0 truncate text-muted-foreground"
              title={picker.modelLabel}
            >
              {picker.modelLabel}
            </span>
          )}
        </div>
      </div>
      {/* pt-2.5 puts the first level on the same line as the first model. */}
      <div
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2.5 pb-1.5 max-sm:gap-0 max-sm:pt-1 max-sm:pb-1"
        onKeyDown={moveBetweenRows}
      >
        {props.traits ? <EffortLevels traits={props.traits} layout="popover" /> : <NoEffortRow />}
      </div>
    </>
  );
}

const FOOTER_SEGMENT =
  "flex h-6 cursor-pointer items-center justify-center gap-1 px-2 text-muted-foreground text-xs outline-none first:rounded-l-md last:rounded-r-md hover:text-foreground data-checked:bg-input/72 data-checked:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset forced-colors:data-checked:outline-2 forced-colors:data-checked:outline-solid forced-colors:data-checked:-outline-offset-2 forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-dashed forced-colors:focus-visible:-outline-offset-2 forced-colors:data-checked:focus-visible:outline-4 forced-colors:data-checked:focus-visible:outline-double forced-colors:data-checked:focus-visible:-outline-offset-4";

function SpeedSegment(props: {
  checked: boolean;
  label: string;
  speed: "fast" | "ultrafast" | null;
  description?: string | undefined;
  onPick: () => void;
}) {
  const sheet = use(DockedPickerContext).layout === "sheet";
  const buttonProps = {
    type: "button",
    role: "radio",
    "aria-checked": props.checked,
    "data-checked": props.checked || undefined,
    className: sheet ? cn(SHEET_SEGMENT, "h-9 flex-none basis-auto px-3.5") : FOOTER_SEGMENT,
    onClick: props.onPick,
  } as const;
  const content = (
    <>
      {props.speed ? <FastBolt ultra={props.speed === "ultrafast"} /> : null}
      {props.label}
    </>
  );
  if (!props.description || sheet) return <button {...buttonProps}>{content}</button>;
  return (
    <SharedTooltipTrigger render={<button {...buttonProps} />} side="top" label={props.description}>
      {content}
    </SharedTooltipTrigger>
  );
}

function SpeedControl(props: { traits: TraitsSelectionInput }) {
  const { t } = useTranslation();
  const sheet = use(DockedPickerContext).layout === "sheet";
  const traits = useTraitsSelection(props.traits);
  const { speedSelect, fastToggle } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  if (traits.modelIsUnavailable || (!speedSelect && !fastToggle)) return null;
  return (
    <div
      role="radiogroup"
      aria-label={speedSelect ? t(speedSelect.label) : fastToggle ? t(fastToggle.label) : undefined}
      className={sheet ? cn(SHEET_TRACK, "p-0.5") : "flex rounded-lg bg-input/40 p-0.5"}
    >
      {speedSelect
        ? selectableProviderOptionChoices(speedSelect).map((option) => (
            <SpeedSegment
              key={option.id}
              checked={option.id === traits.selectValue(speedSelect)}
              speed={serviceTierSpeed(option)}
              label={t(option.label)}
              description={option.description}
              onPick={() => traits.changeSelect(speedSelect, option.id)}
            />
          ))
        : fastToggle
          ? ([false, true] as const).map((value) => (
              <SpeedSegment
                key={String(value)}
                checked={(fastToggle.currentValue === true) === value}
                speed={value ? "fast" : null}
                label={value ? t("Fast") : t("Standard")}
                onPick={() => traits.changeBoolean(fastToggle.id, value)}
              />
            ))
          : null}
    </div>
  );
}

/** Permissions change rarely, so the footer names the mode and nests the choice in a menu. */
function UltracodeControl(props: { traits: TraitsSelectionInput }) {
  const { t } = useTranslation();
  const traits = useTraitsSelection(props.traits);
  const sheet = use(DockedPickerContext).layout === "sheet";
  const { ultracodeToggle } = splitSpeed(traits.selectDescriptors, traits.booleanDescriptors);
  if (traits.modelIsUnavailable || !ultracodeToggle) return null;
  const on = ultracodeToggle.currentValue === true;
  return (
    <button
      type="button"
      aria-pressed={on}
      data-checked={on || undefined}
      className={sheet ? cn(SHEET_SEGMENT, "h-9 flex-none basis-auto px-3.5") : FOOTER_SEGMENT}
      onClick={() => traits.changeBoolean(ultracodeToggle.id, !on)}
    >
      <WorkflowIcon aria-hidden="true" className="size-3" />
      {t(ultracodeToggle.label)}
    </button>
  );
}

function PermissionsMenu(props: {
  runtimeMode: RuntimeMode;
  options: ReadonlyArray<RuntimeModeOption>;
  onChange: (mode: RuntimeMode) => void;
}) {
  const { t } = useTranslation();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const sheet = use(DockedPickerContext).layout === "sheet";
  const current = props.options.find((option) => option.mode === props.runtimeMode);
  if (!current) return null;
  const CurrentIcon = current.icon;
  const currentLabel = t(current.label);
  return (
    <Menu
      open={menuOpen}
      onOpenChange={setMenuOpen}
      onOpenChangeComplete={(open) => {
        if (open) focusCheckedPermission(triggerRef.current);
      }}
    >
      <MenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            data-composer-permissions-trigger
            aria-label={t("Permissions: {mode}", { mode: currentLabel })}
            className={cn(
              "ms-auto flex cursor-pointer items-center gap-1.5 text-muted-foreground outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/[0.09] data-popup-open:text-foreground",
              sheet ? "h-10 rounded-xl px-3 text-[0.8125rem]" : "h-7 rounded-md px-2 text-xs",
            )}
          />
        }
      >
        <CurrentIcon aria-hidden="true" className="size-3.5" />
        {currentLabel}
        <ChevronUpIcon aria-hidden="true" className="size-3" />
      </MenuTrigger>
      <MenuPopup
        side="top"
        align="end"
        {...composerFloatingLayerProps}
        onBlur={(event) => {
          const target = event.relatedTarget;
          if (
            target instanceof Node &&
            !event.currentTarget.contains(target) &&
            !triggerRef.current?.contains(target)
          ) {
            setMenuOpen(false);
          }
        }}
        onKeyDown={(event) => {
          if (
            event.key !== "Tab" ||
            event.shiftKey ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          )
            return;
          event.preventDefault();
          setMenuOpen(false);
          triggerRef.current?.focus();
        }}
      >
        <ComposerPermissionsSection
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={props.options}
          onRuntimeModeChange={props.onChange}
        />
      </MenuPopup>
    </Menu>
  );
}

/** The model picker's footer: speed stays one click away, permissions sit one menu deeper. */
export function ComposerPickerFooter(props: {
  traits: TraitsSelectionInput | null;
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const sheet = use(DockedPickerContext).layout === "sheet";
  return (
    <div
      className={
        sheet
          ? "flex flex-wrap items-center gap-2 px-4 pt-2 pb-3"
          : "flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-2 max-sm:py-1"
      }
    >
      {props.traits ? <SpeedControl traits={props.traits} /> : null}
      {props.traits ? <UltracodeControl traits={props.traits} /> : null}
      <PermissionsMenu
        runtimeMode={props.runtimeMode}
        options={props.runtimeModeOptions}
        onChange={props.onRuntimeModeChange}
      />
    </div>
  );
}
