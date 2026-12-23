import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTranslation } from "../../i18n";
import { Toolbar } from "@base-ui/react/toolbar";
import { type ProviderInstanceId } from "@t3tools/contracts";
import { memo, type Dispatch, type SetStateAction, useLayoutEffect, useRef, useState } from "react";
import { PlusIcon, StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

import { cn } from "~/lib/utils";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function describeUnavailableInstance(entry: ProviderInstanceEntry): string {
  const label = entry.displayName;
  if (!entry.enabled || entry.status === "disabled") {
    return `${label}: Disabled in settings.`;
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const kind =
    entry.status === "error" ? "Unavailable" : entry.status === "warning" ? "Limited" : "Not ready";
  const msg = entry.snapshot.message?.trim();
  return msg ? `${label}: ${kind}. ${msg}` : `${label}: ${kind}.`;
}

const CHIP =
  "relative flex h-9 max-w-full shrink-0 cursor-pointer items-center gap-2 rounded-full border px-3 text-sm whitespace-nowrap outline-none transition-[background-color,border-color,color] pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:border-primary/45 aria-pressed:bg-primary/12 aria-pressed:text-foreground border-border/70 text-muted-foreground not-aria-pressed:not-disabled:active:bg-foreground/[0.06]";

export function ModelPickerProviderChips(props: {
  selectedInstanceId: ProviderInstanceId | null;
  onSelectInstance: (instanceId: ProviderInstanceId | null) => void;
  favoritesOnly: boolean;
  favoritesDisabled?: boolean;
  onToggleFavorites: () => void;
  showAllProviders: boolean;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  badgeTextByInstanceId: ReadonlyMap<ProviderInstanceId, string>;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  /** Searching spans every provider, so the tabs step back until one is tapped. */
  dimmed?: boolean;
}) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the selected chip into the row's view when the selection or the provider list changes
  useLayoutEffect(() => {
    const row = rowRef.current;
    const chip = row?.querySelector<HTMLElement>(
      '[data-model-picker-provider][aria-pressed="true"]',
    );
    if (!row || !chip) return;
    const start = chip.offsetLeft - 12;
    const end = chip.offsetLeft + chip.offsetWidth + 12 - row.clientWidth;
    if (row.scrollLeft > start) row.scrollLeft = start;
    else if (row.scrollLeft < end) row.scrollLeft = end;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new selection or provider list moves the pressed chip, so the row re-scrolls to it.
  }, [props.selectedInstanceId, props.instanceEntries, props.showAllProviders, props.dimmed]);

  return (
    <Toolbar.Root
      data-model-picker-sidebar="true"
      aria-label={t("Providers")}
      orientation="horizontal"
      className="flex min-w-0 shrink-0 items-center pb-2 pl-3"
    >
      <Toolbar.Button
        type="button"
        aria-label={t("Favorites only")}
        title={t("Favorites only")}
        aria-pressed={props.favoritesOnly}
        disabled={props.favoritesDisabled}
        onClick={props.onToggleFavorites}
        className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-muted/60 text-muted-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-warning/12 aria-pressed:text-warning not-aria-pressed:not-disabled:active:bg-muted"
      >
        <StarIcon aria-hidden className={cn("size-5", props.favoritesOnly && "fill-current")} />
      </Toolbar.Button>
      <div aria-hidden className="ml-2 h-5 w-px shrink-0 bg-border" />
      <div
        ref={rowRef}
        className={cn(
          "relative flex min-w-0 flex-1 scroll-px-3 gap-2 overflow-x-auto overscroll-x-contain py-1 pr-4 pl-3 transition-opacity [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          props.dimmed && "opacity-55",
        )}
      >
        {props.showAllProviders ? (
          <Toolbar.Button
            type="button"
            data-model-picker-provider="all"
            aria-pressed={props.selectedInstanceId === null}
            onClick={() => props.onSelectInstance(null)}
            className={CHIP}
          >
            {t("All providers")}
          </Toolbar.Button>
        ) : null}
        {props.instanceEntries.map((entry) => {
          const isUnavailable = !isProviderInstancePickerReady(entry);
          const isContextDisabled = props.disabledInstanceIds?.has(entry.instanceId) ?? false;
          const reachable = props.selectableUnavailableInstanceIds?.has(entry.instanceId) ?? false;
          const isDisabled = (isUnavailable && !reachable) || isContextDisabled;
          const reason = isUnavailable
            ? describeUnavailableInstance(entry)
            : isContextDisabled
              ? (props.getDisabledInstanceTooltip?.(entry) ?? entry.displayName)
              : null;
          return (
            <Toolbar.Button
              key={entry.instanceId}
              type="button"
              data-model-picker-provider={entry.instanceId}
              aria-pressed={!props.dimmed && props.selectedInstanceId === entry.instanceId}
              aria-label={reason ?? entry.displayName}
              title={reason ?? undefined}
              disabled={isDisabled}
              focusableWhenDisabled
              onClick={() => !isDisabled && props.onSelectInstance(entry.instanceId)}
              className={CHIP}
            >
              <ProviderInstanceIcon
                driverKind={entry.driverKind}
                displayName={entry.displayName}
                accentColor={entry.accentColor}
                acpRegistryAgentId={entry.acpRegistryAgentId}
                acpRegistryIconUrl={entry.acpRegistryIconUrl}
                showBadge={shouldShowInstanceBadge(entry, props.instanceEntries)}
                badgeText={props.badgeTextByInstanceId.get(entry.instanceId)}
                className="h-4"
                size="compact"
                iconClassName="size-4"
                indicatorBackground="var(--popover)"
              />
              <span className="truncate">{entry.displayName}</span>
            </Toolbar.Button>
          );
        })}
      </div>
    </Toolbar.Root>
  );
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;
const RAIL_BUTTON_CLASS_NAME =
  "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none";

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(props: {
  entry: ProviderInstanceEntry;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  badgeText: string | undefined;
  selected: boolean;
  hovered: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  setHoveredInstanceId: Dispatch<SetStateAction<ProviderInstanceId | null>>;
}) {
  const { entry } = props;
  const isUnavailable = !isProviderInstancePickerReady(entry);
  const isContextDisabled = props.disabledInstanceIds?.has(entry.instanceId) ?? false;
  const unavailableSelectionIsReachable =
    props.selectableUnavailableInstanceIds?.has(entry.instanceId) ?? false;
  const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
  const isSelected = props.selected;
  const isHovered = props.hovered;
  const showInstanceBadge = shouldShowInstanceBadge(entry, props.instanceEntries);

  const tooltip = isUnavailable
    ? describeUnavailableInstance(entry)
    : isContextDisabled
      ? (props.getDisabledInstanceTooltip?.(entry) ?? entry.displayName)
      : entry.displayName;

  const button = (
    <Toolbar.Button
      className={cn(
        RAIL_BUTTON_CLASS_NAME,
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      data-provider-accent-color={entry.accentColor}
      onClick={() => !isDisabled && props.onSelectInstance(entry.instanceId)}
      onMouseEnter={() => props.setHoveredInstanceId(entry.instanceId)}
      onMouseLeave={() =>
        props.setHoveredInstanceId((current) => (current === entry.instanceId ? null : current))
      }
      onFocus={() => props.setHoveredInstanceId(entry.instanceId)}
      onBlur={() =>
        props.setHoveredInstanceId((current) => (current === entry.instanceId ? null : current))
      }
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={isSelected}
      type="button"
      aria-label={isUnavailable || isContextDisabled ? tooltip : entry.displayName}
    >
      <ProviderInstanceIcon
        driverKind={entry.driverKind}
        displayName={entry.displayName}
        accentColor={entry.accentColor}
        acpRegistryAgentId={entry.acpRegistryAgentId}
        acpRegistryIconUrl={entry.acpRegistryIconUrl}
        showBadge={showInstanceBadge}
        badgeText={props.badgeText}
        className="size-6 z-30"
        iconClassName="size-5"
        indicatorBackground={
          isHovered && !isDisabled
            ? "var(--muted)"
            : isSelected
              ? "var(--background)"
              : "color-mix(in oklab, var(--muted) 30%, transparent)"
        }
      />
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div className="relative w-full" data-model-picker-provider={entry.instanceId}>
      <SharedTooltipTrigger
        render={trigger}
        side={PICKER_TOOLTIP_SIDE}
        sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
        align="center"
        label={<>{tooltip}</>}
      />
    </div>
  );
});

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: ProviderInstanceId | "favorites";
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  /** Resolved over the picker's full instance list, so the rail matches the rows and trigger. */
  badgeTextByInstanceId: ReadonlyMap<ProviderInstanceId, string>;
  showFavorites?: boolean;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  /** Pins an Add provider action under the scrolling provider list. */
  onAddProvider?: () => void;
}) {
  const { t } = useTranslation();
  const { onSelectInstance } = props;
  const showFavorites = props.showFavorites ?? true;
  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const [selectedIndicatorTop, setSelectedIndicatorTop] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected provider item's DOM offset to position the selection indicator
  useLayoutEffect(() => {
    const content = sidebarContentRef.current;
    if (!content) {
      return;
    }
    const selectedItem = Array.from(
      content.querySelectorAll<HTMLElement>("[data-model-picker-provider]"),
    ).find((item) => item.dataset.modelPickerProvider === props.selectedInstanceId);
    if (!selectedItem) {
      setSelectedIndicatorTop(null);
      return;
    }
    setSelectedIndicatorTop(selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10);
  }, [
    // Adding, removing or reordering providers moves the selected item, so the indicator re-measures.
    props.instanceEntries,
    props.selectedInstanceId,
    showFavorites,
  ]);

  return (
    <Toolbar.Root
      className="flex w-11 shrink-0 flex-col overflow-hidden bg-muted/30"
      data-model-picker-sidebar="true"
      aria-label={t("Providers")}
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div ref={sidebarContentRef} className="relative flex min-h-full flex-col gap-1 p-1">
          {selectedIndicatorTop !== null ? (
            <div
              data-model-picker-selected-indicator="true"
              className="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[top] duration-200 ease-out forced-colors:bg-[Highlight] motion-reduce:transition-none"
              style={{ top: selectedIndicatorTop }}
            />
          ) : null}
          {showFavorites ? (
            <>
              <div className="relative w-full" data-model-picker-provider="favorites">
                <SharedTooltipTrigger
                  render={
                    <Toolbar.Button
                      className={cn(
                        "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",
                      )}
                      onClick={() => onSelectInstance("favorites")}
                      type="button"
                      aria-label={t("Favorites")}
                      aria-pressed={props.selectedInstanceId === "favorites"}
                    >
                      <StarIcon className="size-5 fill-current shrink-0" aria-hidden />
                    </Toolbar.Button>
                  }
                  side={PICKER_TOOLTIP_SIDE}
                  sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                  align="center"
                  label={<>{t("Favorites")}</>}
                />
              </div>
              <div className="border-b border-border/70" aria-hidden="true" />
            </>
          ) : null}

          {props.instanceEntries.map((entry) => (
            <ModelPickerSidebarItem
              key={entry.instanceId}
              entry={entry}
              instanceEntries={props.instanceEntries}
              badgeText={props.badgeTextByInstanceId.get(entry.instanceId)}
              selected={props.selectedInstanceId === entry.instanceId}
              hovered={hoveredInstanceId === entry.instanceId}
              disabledInstanceIds={props.disabledInstanceIds}
              selectableUnavailableInstanceIds={props.selectableUnavailableInstanceIds}
              getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
              onSelectInstance={props.onSelectInstance}
              setHoveredInstanceId={setHoveredInstanceId}
            />
          ))}
        </div>
      </div>
      {props.onAddProvider ? (
        <div className="shrink-0 p-1 pt-0">
          <SharedTooltipTrigger
            render={
              <Toolbar.Button
                className={cn(
                  RAIL_BUTTON_CLASS_NAME,
                  "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                )}
                onClick={props.onAddProvider}
                type="button"
                aria-label={t("Add provider")}
              >
                <PlusIcon className="size-5 shrink-0" aria-hidden />
              </Toolbar.Button>
            }
            side={PICKER_TOOLTIP_SIDE}
            sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
            align="center"
            label={t("Add provider")}
          />
        </div>
      ) : null}
    </Toolbar.Root>
  );
});
