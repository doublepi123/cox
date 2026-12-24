import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTranslation } from "../../i18n";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type ProviderInstanceId,
  type EnvironmentId,
  type ProviderDriverKind,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { Badge } from "../ui/badge";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

import { cn } from "~/lib/utils";
import { ModelPickerContent, resolveModelPickerSelectedModel } from "./ModelPickerContent";
import { ChatGptSharingControl } from "./ChatGptSharingControl";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ModelEsque, getDisplayModelName, getTriggerDisplayModelName } from "./providerIconUtils";
import {
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { takeOpenTarget, useComposerMenuProps } from "./composerEventScope";
import { shortcutLabelForCommand } from "../../keybindings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useHistoryBackDismiss } from "~/lib/historyBackDismiss";
import {
  ModelPickerSheetPopup,
  ModelPickerSheetRoot,
  ModelPickerSheetTrigger,
} from "./ModelPickerSheet";

/** Holds the page still behind the open picker; its lifetime is the popup element's. */
function lockBackgroundScroll(popup: HTMLElement | null) {
  if (!popup) return;
  const ownerDocument = popup.ownerDocument;
  const ownerWindow = ownerDocument.defaultView ?? window;
  const { documentElement, body } = ownerDocument;
  const previousDocumentOverscrollBehavior = documentElement.style.overscrollBehavior;
  const previousBodyOverflow = body.style.overflow;
  const previousBodyPaddingRight = body.style.paddingRight;
  const scrollbarWidth = ownerWindow.innerWidth - documentElement.clientWidth;

  documentElement.style.overscrollBehavior = "contain";
  body.style.overflow = "hidden";
  if (scrollbarWidth > 0) {
    body.style.paddingRight = `${scrollbarWidth}px`;
  }

  const shouldAllowOverlayScroll = (target: EventTarget | null) => {
    return (
      target instanceof ownerWindow.Element &&
      target.closest("[data-model-picker-content], [data-model-picker-effort]")
    );
  };
  const preventBackgroundWheel = (event: WheelEvent) => {
    if (shouldAllowOverlayScroll(event.target)) {
      return;
    }
    event.preventDefault();
  };
  const preventBackgroundTouchMove = (event: TouchEvent) => {
    if (shouldAllowOverlayScroll(event.target)) {
      return;
    }
    event.preventDefault();
  };

  ownerDocument.addEventListener("wheel", preventBackgroundWheel, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener("touchmove", preventBackgroundTouchMove, {
    capture: true,
    passive: false,
  });

  return () => {
    ownerDocument.removeEventListener("wheel", preventBackgroundWheel, { capture: true });
    ownerDocument.removeEventListener("touchmove", preventBackgroundTouchMove, { capture: true });
    documentElement.style.overscrollBehavior = previousDocumentOverscrollBehavior;
    body.style.overflow = previousBodyOverflow;
    body.style.paddingRight = previousBodyPaddingRight;
  };
}

/**
 * What a docked effort column needs from its picker: the model it serves, and whether it sits
 * in the desktop popover or the phone bottom sheet.
 */
export const DockedPickerContext = createContext<{
  modelLabel: string;
  modelName?: string | undefined;
  layout: "popover" | "sheet";
}>({ modelLabel: "", layout: "popover" });

export const ProviderModelPicker = memo(function ProviderModelPicker(props: {
  environmentId: EnvironmentId | null;
  activeInstanceId: ProviderInstanceId;
  model: string;
  selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
  onToggleModel?: (instanceId: ProviderInstanceId, model: string) => void;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  activeProviderIconClassName?: string;
  instanceIndicatorBackground?: string;
  size?: ComposerControlSize;
  compact?: boolean;
  isComposerOwned?: boolean;
  popupAlign?: "start" | "end";
  disabled?: boolean;
  terminalOpen?: boolean;
  open?: boolean;
  triggerClassName?: string;
  triggerLabel?: string;
  triggerAriaLabel?: string;
  onOpenChange?: (open: boolean) => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  /** Shows a + under the provider rail; the picker closes before this runs. */
  onAddProvider?: () => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  /** Shown after the model name inside the same trigger, such as the effort level. */
  triggerSuffix?: ReactNode;
  /** Names the suffix for the tooltip and screen readers. */
  triggerDetail?: string | null;
  /** Composer shortcuts this trigger answers besides the picker's own. */
  triggerShortcuts?: string;
  /**
   * Docks an effort column beside the list and a footer under both. The popup then stays open
   * until Escape or an outside press, and picking a model moves focus to its levels.
   */
  effortColumn?: ReactNode;
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  const composerFloatingLayerProps = useComposerMenuProps();
  const [uncontrolledIsMenuOpen, setUncontrolledIsMenuOpen] = useState(false);
  const isMenuOpen = props.open ?? uncontrolledIsMenuOpen;
  const registry = useContext(RegistryContext);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const refreshModelCatalog = useEffectEvent(() => {
    const environmentId = props.environmentId;
    if (environmentId === null) return;
    const config = registry.get(serverEnvironment.configValueAtom(environmentId));
    if (config?.environment.capabilities.modelCatalogRefresh !== true) return;
    void refreshProviders({ environmentId, input: { modelCatalogOnly: true } });
  });
  useEffect(() => {
    if (isMenuOpen) refreshModelCatalog();
  }, [isMenuOpen]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const size = props.size ?? "sm";
  const docked = props.effortColumn !== undefined;
  const coarsePointer = useMediaQuery({ pointer: "coarse" });
  // Touch screens narrower than a laptop get the bottom sheet; mouse and trackpad keep the popover.
  const touchBelowLaptop = useMediaQuery({ max: "lg", pointer: "coarse" });
  const sheet = docked && touchBelowLaptop;

  const activeEntry =
    props.instanceEntries.find((entry) => entry.instanceId === props.activeInstanceId) ?? null;

  const activeInstanceId = props.activeInstanceId;
  const selectedInstanceOptions = props.modelOptionsByInstance.get(activeInstanceId) ?? [];
  const selectedModel =
    resolveModelPickerSelectedModel({
      driverKind: activeEntry?.driverKind,
      model: props.model,
      options: selectedInstanceOptions,
    }) ??
    (activeEntry?.driverKind === "opencode" || activeEntry?.driverKind === "antigravity"
      ? undefined
      : selectedInstanceOptions[0]);
  const triggerTitle = selectedModel
    ? getTriggerDisplayModelName(selectedModel, activeEntry?.driverKind)
    : props.model === ANTIGRAVITY_DEFAULT_MODEL
      ? "Choose model"
      : props.model || "Choose model";
  const modelName = selectedModel ? getDisplayModelName(selectedModel) : undefined;
  const triggerLabel = selectedModel
    ? `${getDisplayModelName(selectedModel)}${selectedModel.isUnavailable ? " (Unavailable)" : ""}`
    : triggerTitle;
  const showInstanceBadge =
    activeEntry !== null && shouldShowInstanceBadge(activeEntry, props.instanceEntries);
  const instanceBadgeText =
    activeEntry !== null && showInstanceBadge
      ? resolveProviderInstanceInitials(activeEntry, props.instanceEntries)
      : undefined;

  const setIsMenuOpen = (open: boolean) => {
    props.onOpenChange?.(open);
    if (props.open === undefined) {
      setUncontrolledIsMenuOpen(open);
    }
  };
  // Android's Back gesture closes the sheet instead of leaving the app with it still open.
  useHistoryBackDismiss(sheet && isMenuOpen, () => setIsMenuOpen(false));

  /**
   * Focuses the selected reasoning level, else the first level. With `rows: "any"` it falls back
   * to the column's other options. False when nothing took focus.
   */
  const focusEffort = (rows: "levels" | "any") => {
    const column = popupRef.current?.querySelector("[data-model-picker-effort]");
    const first = (selector: string) =>
      column?.querySelector<HTMLElement>(`${selector}[aria-checked="true"]:not(:disabled)`) ??
      column?.querySelector<HTMLElement>(`${selector}:not(:disabled)`);
    const row =
      first("[data-effort-level]") ?? (rows === "any" ? first("[data-effort-row]") : null);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
    return row != null;
  };
  const openTarget = (target: "effort" | "permissions") => {
    if (target === "effort") {
      focusEffort("any");
      return;
    }
    popupRef.current
      ?.querySelector<HTMLButtonElement>("[data-composer-permissions-trigger]")
      ?.click();
  };

  const handleInstanceModelChange = (instanceId: ProviderInstanceId, model: string) => {
    if (props.disabled) return;
    props.onInstanceModelChange(instanceId, model);
    if (!docked) {
      setIsMenuOpen(false);
      return;
    }
    // A pick from search results drops the soft keyboard, so the levels come back into view.
    if (sheet && document.activeElement === searchInputRef.current) {
      searchInputRef.current?.blur();
    }
    // The column renders the new model's levels on commit.
    window.requestAnimationFrame(() => focusEffort("levels"));
  };

  const shortcutLabel = props.keybindings
    ? shortcutLabelForCommand(props.keybindings, "modelPicker.toggle")
    : null;
  const selectedEntries = props.selectedModels?.map((selection) => {
    const entry = props.instanceEntries.find(
      (candidate) => candidate.instanceId === selection.instanceId,
    );
    const model = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model: selection.model,
      options: props.modelOptionsByInstance.get(selection.instanceId) ?? [],
    });
    const unavailable = model?.isUnavailable ? " (Unavailable)" : "";
    return {
      ...selection,
      entry,
      label: model
        ? `${getTriggerDisplayModelName(model, entry?.driverKind)}${unavailable}`
        : selection.model,
      fullLabel: model ? `${getDisplayModelName(model)}${unavailable}` : selection.model,
    };
  });
  const multipleLabel = selectedEntries
    ? selectedEntries.length === 0
      ? "Choose models"
      : `${selectedEntries
          .slice(0, 2)
          .map((selection) => selection.label)
          .join(", ")}${selectedEntries.length > 2 ? `, ${selectedEntries.length - 2} more` : ""}`
    : undefined;
  const allModelNames = selectedEntries
    ? selectedEntries.map((selection) => selection.fullLabel).join(", ") || "Choose models"
    : undefined;
  const triggerTooltipContent = [
    props.triggerLabel ?? allModelNames ?? triggerLabel,
    props.triggerDetail,
    shortcutLabel,
  ]
    .filter(Boolean)
    .join(" · ");

  const triggerText = props.triggerLabel ?? multipleLabel ?? triggerTitle;
  const triggerTextProps = {
    className: "min-w-0 flex-1 overflow-hidden truncate",
    "data-chat-provider-model-picker-label": "true",
  } as const;

  const picker = (
    <ModelPickerContent
      searchInputRef={searchInputRef}
      environmentId={props.environmentId}
      activeInstanceId={activeInstanceId}
      model={props.model}
      {...(props.selectedModels !== undefined ? { selectedModels: props.selectedModels } : {})}
      {...(props.onToggleModel
        ? {
            onToggleModel: (instanceId: ProviderInstanceId, model: string) => {
              if (!props.disabled) props.onToggleModel?.(instanceId, model);
            },
          }
        : {})}
      lockedProvider={props.lockedProvider}
      lockedContinuationGroupKey={props.lockedContinuationGroupKey ?? null}
      instanceEntries={props.instanceEntries}
      {...(props.keybindings ? { keybindings: props.keybindings } : {})}
      modelOptionsByInstance={props.modelOptionsByInstance}
      terminalOpen={props.terminalOpen ?? false}
      onRequestClose={() => setIsMenuOpen(false)}
      {...(props.onOpenProviderSetup ? { onOpenProviderSetup: props.onOpenProviderSetup } : {})}
      {...(props.onAddProvider
        ? {
            onAddProvider: () => {
              setIsMenuOpen(false);
              props.onAddProvider?.();
            },
          }
        : {})}
      getModelDisabledReason={(instanceId, model) =>
        props.disabled
          ? "Model picker is disabled"
          : (props.getModelDisabledReason?.(instanceId, model) ?? null)
      }
      onInstanceModelChange={handleInstanceModelChange}
      {...(docked ? { docked, onFocusEffort: () => void focusEffort("any") } : {})}
      {...(sheet ? { layout: "sheet" as const } : {})}
    />
  );

  const onOpenChange = (open: boolean) => {
    if (props.disabled) {
      setIsMenuOpen(false);
      return;
    }
    setIsMenuOpen(open);
  };
  const onOpenChangeComplete = (open: boolean) => {
    const target = takeOpenTarget(triggerRef.current);
    if (open && docked && target) openTarget(target);
  };
  const triggerControl = (
    <ComposerControl
      ref={triggerRef}
      aria-label={[
        props.triggerAriaLabel ?? props.triggerLabel ?? allModelNames ?? triggerLabel,
        props.triggerDetail,
      ]
        .filter(Boolean)
        .join(", ")}
      size={size}
      data-chat-provider-model-picker="true"
      data-composer-shortcut={props.triggerShortcuts}
      onClick={(event) => {
        if (!isMenuOpen || !docked) return;
        const target = takeOpenTarget(triggerRef.current);
        if (!target) return;
        // A shortcut aimed at the open picker moves within it instead of closing it.
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
        openTarget(target);
      }}
      className={cn(
        "min-w-0 shrink justify-between whitespace-nowrap",
        props.compact ? "max-w-42 shrink-0" : !props.isComposerOwned && "max-w-48 sm:max-w-56",
        props.triggerClassName,
      )}
      disabled={props.disabled}
    />
  );
  const triggerContent = (
    <span className={cn("flex min-w-0 flex-1 items-center", size === "xs" ? "gap-1" : "gap-1.5")}>
      {selectedEntries && props.triggerLabel === undefined ? (
        <span
          data-chat-provider-model-picker-icon
          className="flex shrink-0 items-center -space-x-1"
          aria-hidden="true"
        >
          {selectedEntries
            .slice(0, 3)
            .map((selection) =>
              selection.entry ? (
                <ProviderInstanceIcon
                  key={`${selection.instanceId}:${selection.model}`}
                  driverKind={selection.entry.driverKind}
                  displayName={selection.entry.displayName}
                  accentColor={selection.entry.accentColor}
                  acpRegistryAgentId={selection.entry.acpRegistryAgentId}
                  acpRegistryIconUrl={selection.entry.acpRegistryIconUrl}
                  className="size-4 rounded-full bg-(--chat-composer-glass-surface,var(--background)) ring-2 ring-(--chat-composer-glass-surface,var(--background))"
                  iconClassName="size-4"
                />
              ) : null,
            )}
          {selectedEntries.length > 3 ? (
            <span className="relative z-30 flex size-4 items-center justify-center rounded-full bg-(--chat-composer-glass-surface,var(--background)) text-3xs ring-2 ring-(--chat-composer-glass-surface,var(--background))">
              +{selectedEntries.length - 3}
            </span>
          ) : null}
        </span>
      ) : activeEntry && props.triggerLabel === undefined ? (
        // Narrow compacted composers hide the provider icon before truncating the name.
        <span data-chat-provider-model-picker-icon className="contents">
          <ProviderInstanceIcon
            driverKind={activeEntry.driverKind}
            displayName={activeEntry.displayName}
            accentColor={activeEntry.accentColor}
            acpRegistryAgentId={activeEntry.acpRegistryAgentId}
            acpRegistryIconUrl={activeEntry.acpRegistryIconUrl}
            showBadge={showInstanceBadge}
            badgeText={instanceBadgeText}
            className="h-4"
            size="compact"
            // The control's -mx-0.5 on SVGs would let the tab cover more of the logo.
            iconClassName={cn("size-4 mx-0!", props.activeProviderIconClassName)}
            indicatorBackground={props.instanceIndicatorBackground ?? "var(--contrast-input)"}
          />
        </span>
      ) : null}
      {props.isComposerOwned ? (
        <span {...triggerTextProps}>{triggerText}</span>
      ) : (
        <SharedTooltipTrigger
          render={<span {...triggerTextProps} />}
          side="top"
          label={triggerTooltipContent}
        >
          {triggerText}
        </SharedTooltipTrigger>
      )}
      {props.triggerSuffix}
      {selectedModel?.isUnavailable && !selectedEntries && props.triggerLabel === undefined ? (
        <Badge variant="outline" size="sm">
          {t("Unavailable")}
        </Badge>
      ) : null}
    </span>
  );

  if (sheet) {
    return (
      <ModelPickerSheetRoot
        open={isMenuOpen}
        onOpenChange={onOpenChange}
        onOpenChangeComplete={onOpenChangeComplete}
      >
        <ModelPickerSheetTrigger render={triggerControl}>{triggerContent}</ModelPickerSheetTrigger>
        <ModelPickerSheetPopup
          onPopup={(popup) => {
            popupRef.current = popup;
          }}
          {...(props.isComposerOwned
            ? { floatingLayerProps: { "data-chat-composer-floating-layer": "true" } }
            : {})}
          {...(props.isComposerOwned && composerFloatingLayerProps.finalFocus
            ? { onKeyboardClose: composerFloatingLayerProps.finalFocus }
            : {})}
          summary={
            <>
              {activeEntry ? (
                <ProviderInstanceIcon
                  driverKind={activeEntry.driverKind}
                  displayName={activeEntry.displayName}
                  accentColor={activeEntry.accentColor}
                  acpRegistryAgentId={activeEntry.acpRegistryAgentId}
                  acpRegistryIconUrl={activeEntry.acpRegistryIconUrl}
                  className="size-3.5"
                  iconClassName="size-3.5"
                  indicatorBackground="var(--popover)"
                />
              ) : null}
              <span className="min-w-0 truncate">
                {[allModelNames ?? triggerLabel, props.triggerDetail].filter(Boolean).join(" · ")}
              </span>
            </>
          }
        >
          <DockedPickerContext value={{ modelLabel: triggerTitle, modelName, layout: "sheet" }}>
            <div className="flex min-h-0 shrink flex-col">{picker}</div>
            <div
              data-model-picker-effort
              className="shrink-0 border-t border-border/60 group-has-[[data-model-picker-content]_input:focus]/sheet:[@media(max-height:620px)]:hidden"
              onKeyDown={(event) => {
                const step =
                  event.key === "ArrowRight" || event.key === "ArrowDown"
                    ? 1
                    : event.key === "ArrowLeft" || event.key === "ArrowUp"
                      ? -1
                      : 0;
                if (step === 0 || event.altKey || event.ctrlKey || event.metaKey) return;
                const group = (event.target as HTMLElement).closest("[role=radiogroup]");
                const rows = Array.from(
                  group?.querySelectorAll<HTMLElement>("[data-effort-row]:not(:disabled)") ?? [],
                );
                const index = rows.indexOf(event.target as HTMLElement);
                const next = rows[index + step];
                if (index < 0 || !next) return;
                event.preventDefault();
                event.stopPropagation();
                next.focus();
              }}
            >
              {props.effortColumn}
            </div>
            <div className="shrink-0 group-has-[[data-model-picker-content]_input:focus]/sheet:[@media(max-height:620px)]:hidden">
              {props.footer}
              {props.selectedModels === undefined ? (
                <ChatGptSharingControl provider={activeEntry?.snapshot ?? null} />
              ) : null}
            </div>
          </DockedPickerContext>
        </ModelPickerSheetPopup>
      </ModelPickerSheetRoot>
    );
  }

  return (
    <Popover
      open={isMenuOpen}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <PopoverTrigger render={triggerControl}>{triggerContent}</PopoverTrigger>
      <PopoverPopup
        {...(props.isComposerOwned ? composerFloatingLayerProps : {})}
        aria-label={t("Choose model")}
        ref={(popup) => {
          popupRef.current = popup;
          const unlock = lockBackgroundScroll(popup);
          return () => {
            popupRef.current = null;
            unlock?.();
          };
        }}
        // Touch keeps the soft keyboard closed until the search is tapped; the popup holds focus.
        initialFocus={(openType) =>
          coarsePointer || openType === "touch" ? popupRef.current : searchInputRef.current
        }
        align={props.popupAlign ?? "start"}
        {...(docked ? { collisionAvoidance: { align: "shift", fallbackAxisSide: "none" } } : {})}
        presentation="model-picker"
        padding="none"
        touchBackdrop
      >
        {props.effortColumn ? (
          <DockedPickerContext value={{ modelLabel: triggerTitle, modelName, layout: "popover" }}>
            <div className="flex max-h-[calc(var(--available-height)-2px)] max-w-(--available-width) flex-col">
              {/* Phones stack the list over the levels. A short popup keeps every level and
                  shrinks the list down to its search row; while searching the results win. */}
              <div className="group/docked flex max-h-86.5 max-sm:max-h-none max-sm:min-h-0 max-sm:flex-col">
                {picker}
                <div
                  data-model-picker-effort
                  className="flex min-h-0 w-48 shrink-0 flex-col border-l border-border/70 bg-muted/40 max-sm:max-h-64 max-sm:min-h-24 max-sm:w-full max-sm:shrink max-sm:border-t max-sm:group-has-[[data-model-picker-searching]]/docked:shrink-[1000] max-sm:border-l-0"
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" || event.altKey || event.ctrlKey || event.metaKey)
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    searchInputRef.current?.focus();
                  }}
                >
                  {props.effortColumn}
                </div>
              </div>
              {props.footer}
              {props.selectedModels === undefined ? (
                <ChatGptSharingControl provider={activeEntry?.snapshot ?? null} />
              ) : null}
            </div>
          </DockedPickerContext>
        ) : (
          picker
        )}
        {props.selectedModels === undefined && !docked ? (
          <ChatGptSharingControl provider={activeEntry?.snapshot ?? null} />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
});
