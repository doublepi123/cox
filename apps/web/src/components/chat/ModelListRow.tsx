import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { useTranslation } from "../../i18n";
import { type ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts";
import { memo } from "react";
import { CheckIcon, StarIcon } from "lucide-react";
import { getDisplayModelName } from "./providerIconUtils";
import { ComboboxItem } from "../ui/combobox";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Kbd } from "../ui/kbd";

import { cn } from "~/lib/utils";
import { modelPickerModelKey } from "./modelPickerKeys";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export const ModelListRow = memo(function ModelListRow(props: {
  index: number;
  slug: string;
  name: string;
  subProvider?: string | undefined;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  providerDisplayName: string;
  providerAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  isFavorite: boolean;
  /** In Favorites every row is starred, so the star shows only on hover. */
  favoriteStarOnHover?: boolean;
  isSelected: boolean;
  /** Marks this instance apart from another of the same provider. */
  showInstanceBadge: boolean;
  providerBadgeText?: string | undefined;
  showNewBadge?: boolean;
  unavailable?: boolean;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
  /** Phone sheet rows: 48px tall, larger text, logo and star. */
  comfortable?: boolean;
  hideSubProvider?: boolean;
}) {
  const { t } = useTranslation();
  const model = {
    slug: props.slug,
    name: props.name,
    subProvider: props.subProvider,
  };

  const row = (
    <ComboboxItem
      hideIndicator
      selectedFill={false}
      density={props.comfortable ? "comfortable" : "default"}
      index={props.index}
      value={modelPickerModelKey(props.instanceId, props.slug)}
      disabled={Boolean(props.disabledReason)}
      layout="model"
      disabledHover={Boolean(props.disabledReason)}
    >
      {/* One row shape in every tab: the logo names the provider, so Favorites needs no second line. */}
      <ProviderInstanceIcon
        driverKind={props.driverKind}
        displayName={props.providerDisplayName}
        accentColor={props.providerAccentColor}
        acpRegistryAgentId={props.acpRegistryAgentId}
        acpRegistryIconUrl={props.acpRegistryIconUrl}
        showBadge={props.showInstanceBadge}
        badgeText={props.providerBadgeText}
        className={props.comfortable ? "size-5" : "h-4"}
        size={props.comfortable ? "default" : "compact"}
        iconClassName={props.comfortable ? "size-5" : "size-4"}
        indicatorBackground="var(--popover)"
      />
      <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
        <div
          title={getDisplayModelName(model)}
          className={cn(
            "min-w-0 truncate font-normal leading-snug",
            props.comfortable ? "text-[0.9375rem]" : "text-sm",
            props.comfortable && props.isSelected && "font-medium",
          )}
        >
          {getDisplayModelName(model)}
          {/* The logo is decorative, so name the provider for screen readers. */}
          <span className="sr-only">, {props.providerDisplayName}</span>
        </div>
        {props.subProvider ? (
          <span
            className={
              props.hideSubProvider
                ? "sr-only"
                : "min-w-0 shrink truncate text-xs text-muted-foreground/70"
            }
          >
            {props.subProvider}
          </span>
        ) : null}
        {props.showNewBadge ? (
          <span
            className="shrink-0 rounded border border-update/35 bg-update/15 px-0.5 py-px text-3xs font-bold uppercase leading-none tracking-wide text-update-foreground"
            aria-label={t("New model")}
          >
            {t("New")}
          </span>
        ) : null}
        {props.unavailable ? (
          <Badge variant="outline" size="sm">
            {t("Unavailable")}
          </Badge>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {props.jumpLabel ? <Kbd>{props.jumpLabel}</Kbd> : null}
        <Tooltip>
          <span className="inline-flex min-w-0 -mr-1 shrink-0">
            <TooltipTrigger
              render={
                <Button
                  size={props.comfortable ? "icon-sm" : "icon-xs"}
                  variant="ghost-muted"
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onToggleFavorite(props.instanceId, props.slug);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") event.stopPropagation();
                  }}
                  disabled={Boolean(props.disabledReason)}
                  aria-label={t(props.isFavorite ? "Remove from favorites" : "Add to favorites")}
                >
                  <StarIcon
                    className={cn(
                      props.comfortable ? "size-4" : "size-3.5 sm:size-3",
                      props.isFavorite && "fill-current text-warning",
                      (!props.isFavorite || props.favoriteStarOnHover) &&
                        "opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100",
                    )}
                  />
                </Button>
              }
            />
          </span>
          <TooltipPopup side="top" align="center">
            {t(props.isFavorite ? "Remove from favorites" : "Add to favorites")}
          </TooltipPopup>
        </Tooltip>
        {/* Last, and always reserved, so stars and the check keep fixed columns. */}
        <CheckIcon
          className={cn(
            props.comfortable ? "size-4 text-primary" : "size-3.5",
            !props.isSelected && "invisible",
          )}
          aria-hidden="true"
        />
      </div>
    </ComboboxItem>
  );

  if (!props.disabledReason) {
    return row;
  }

  return (
    <SharedTooltipTrigger
      render={row}
      side="left"
      align="center"
      label={<>{props.disabledReason}</>}
      disabled={false}
    />
  );
});
