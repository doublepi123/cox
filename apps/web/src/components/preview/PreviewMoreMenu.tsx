import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useTranslation } from "../../i18n";
import type { DesktopPreviewColorScheme } from "@t3tools/contracts";
import { Minus, MoreVertical, Plus as PlusIcon, RotateCcw } from "lucide-react";

import { Button } from "~/components/ui/button";
import { useIsCompactPhoneViewport } from "~/mobile/mobileShellBridge";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuGroup,
  MenuGroupLabel,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";

const COLOR_SCHEME_OPTIONS: ReadonlyArray<{
  value: DesktopPreviewColorScheme;
  label: string;
}> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export interface PreviewMoreMenuActions {
  readonly hardReload: () => void;
  readonly setColorScheme: (colorScheme: DesktopPreviewColorScheme) => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly resetZoom: () => void;
  readonly clearCookies: () => void;
  readonly clearCache: () => void;
}

export interface PreviewMoreMenuPageActions {
  readonly copyUrl: () => void;
  readonly openInSystemBrowser: () => void;
}

interface Props {
  enabled: boolean;
  actions?: PreviewMoreMenuActions | undefined;
  pageActions?: PreviewMoreMenuPageActions | undefined;
  zoomFactor: number;
  colorScheme: DesktopPreviewColorScheme;
  deviceToolbarVisible: boolean;
  onToggleDeviceToolbar: () => void;
  profileName: string | undefined;
  capture?: ((action: "screenshot" | "recordingStart" | "recordingStop") => void) | undefined;
  move?: { readonly label: string; readonly onMove: () => void };
}

const MenuTriggerButton = () => {
  const { t } = useTranslation();
  return (
    <SharedTooltipTrigger
      render={
        <MenuTrigger
          render={
            <Button variant="ghost" size="icon-xs" type="button" aria-label={t("Preview menu")} />
          }
        />
      }
      label={t("More")}
    >
      <MoreVertical />
    </SharedTooltipTrigger>
  );
};

export function PreviewMoreMenu({
  enabled,
  actions,
  pageActions,
  zoomFactor,
  colorScheme,
  deviceToolbarVisible,
  onToggleDeviceToolbar,
  profileName,
  capture,
  move,
}: Props) {
  const { t } = useTranslation();
  const compactPhone = useIsCompactPhoneViewport();
  const density = compactPhone ? "touch" : "default";
  const zoomLabel = `${Math.round(zoomFactor * 100)}%`;
  const disabled = !enabled;
  return (
    <Menu>
      <MenuTriggerButton />
      <MenuPopup align="end" sideOffset={6}>
        {pageActions ? (
          <>
            <MenuItem density={density} onClick={pageActions.copyUrl}>
              {t("Copy URL")}
            </MenuItem>
            <MenuItem density={density} onClick={pageActions.openInSystemBrowser}>
              {t("Open in system browser")}
            </MenuItem>
          </>
        ) : null}
        {pageActions && actions ? <MenuSeparator /> : null}
        {actions ? (
          <>
            <MenuItem density={density} onClick={actions.hardReload} disabled={disabled}>
              {t("Hard reload")}
            </MenuItem>
            {move ? (
              <MenuItem density={density} onClick={move.onMove}>
                {move.label}
              </MenuItem>
            ) : null}
            {capture ? (
              <MenuSub>
                <MenuSubTrigger density={density}>{t("Capture")}</MenuSubTrigger>
                <MenuSubPopup>
                  <MenuItem density={density} onClick={() => capture("screenshot")}>
                    {t("Take screenshot")}
                  </MenuItem>
                  <MenuItem density={density} onClick={() => capture("recordingStart")}>
                    {t("Start recording")}
                  </MenuItem>
                  <MenuItem density={density} onClick={() => capture("recordingStop")}>
                    {t("Stop recording")}
                  </MenuItem>
                </MenuSubPopup>
              </MenuSub>
            ) : null}
            <MenuItem density={density} onClick={onToggleDeviceToolbar} disabled={disabled}>
              {deviceToolbarVisible ? t("Hide device toolbar") : t("Show device toolbar")}
            </MenuItem>
            <MenuSub>
              <MenuSubTrigger density={density} disabled={disabled}>
                {t("Appearance")}
              </MenuSubTrigger>
              <MenuSubPopup>
                <MenuRadioGroup
                  value={colorScheme}
                  onValueChange={(value) =>
                    actions.setColorScheme(value as DesktopPreviewColorScheme)
                  }
                >
                  {COLOR_SCHEME_OPTIONS.map((option) => (
                    <MenuRadioItem key={option.value} value={option.value}>
                      {t(option.label)}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuSubPopup>
            </MenuSub>
            <MenuSeparator />
            <MenuItem
              density={density}
              closeOnClick={false}
              onClick={(event: React.MouseEvent) => event.preventDefault()}
              align="between"
              disabled={disabled}
            >
              <span>{t("Zoom")}</span>
              <span
                className={compactPhone ? "flex items-center gap-2" : "flex items-center gap-1"}
              >
                <Button
                  variant="outline"
                  size={compactPhone ? "icon-lg" : "icon-xs"}
                  type="button"
                  onClick={actions.zoomOut}
                  aria-label={t("Zoom out")}
                  disabled={disabled}
                >
                  <Minus />
                </Button>
                <span className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
                  {zoomLabel}
                </span>
                <Button
                  variant="outline"
                  size={compactPhone ? "icon-lg" : "icon-xs"}
                  type="button"
                  onClick={actions.zoomIn}
                  aria-label={t("Zoom in")}
                  disabled={disabled}
                >
                  <PlusIcon />
                </Button>
                <Button
                  variant="ghost"
                  size={compactPhone ? "icon-lg" : "icon-xs"}
                  type="button"
                  onClick={actions.resetZoom}
                  aria-label={t("Reset zoom")}
                  disabled={disabled}
                >
                  <RotateCcw />
                </Button>
              </span>
            </MenuItem>
            <MenuSeparator />
            <MenuGroup>
              {profileName ? (
                <MenuGroupLabel truncate>
                  <span className="block truncate">
                    {t("Profile: {name}", { name: profileName })}
                  </span>
                </MenuGroupLabel>
              ) : null}
              <MenuItem density={density} onClick={actions.clearCookies}>
                {t("Clear cookies")}
              </MenuItem>
              <MenuItem density={density} onClick={actions.clearCache}>
                {t("Clear cache")}
              </MenuItem>
            </MenuGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
