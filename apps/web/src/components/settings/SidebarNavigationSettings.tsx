import {
  NAVIGATION_ENTRY_LABELS,
  OPTIONAL_NAVIGATION_ENTRIES,
} from "@t3tools/client-runtime/navigation-entries";
import { useTranslation } from "../../i18n";
import { ChartNoAxesColumnIcon, ChevronDownIcon, CircleDotIcon } from "lucide-react";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const NAVIGATION_ENTRY_ICONS = {
  pullRequests: PullRequestGlyph.pullRequest,
  issues: CircleDotIcon,
  usage: ChartNoAxesColumnIcon,
} as const;

export function SidebarNavigationSettings() {
  const { t } = useTranslation();
  const setting = useSearchableSetting();
  const [hidden, setHidden] = useHiddenNavigationEntries();
  const visibleCount = OPTIONAL_NAVIGATION_ENTRIES.filter(
    (entry) => !hidden.includes(entry),
  ).length;
  return (
    <SettingsRow
      {...setting("navigation-entries")}
      devicePreference
      description={
        <>{t("Choose which links appear in the sidebar. Settings always stays visible. Saved on this device.")}</>
      }
      resetAction={
        hidden.length > 0 ? (
          <SettingResetButton
            label={t("Show all navigation entries")}
            onClick={() => setHidden([])}
          />
        ) : null
      }
      control={
        <div className="w-full sm:w-44">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={t("Navigation entries: {enabled} of {total} on", { enabled: visibleCount, total: OPTIONAL_NAVIGATION_ENTRIES.length })}
                />
              }
            >
              {t("{visible} of {total} on", { visible: visibleCount, total: OPTIONAL_NAVIGATION_ENTRIES.length })}
              <ChevronDownIcon aria-hidden />
            </MenuTrigger>
          <MenuPopup align="end">
            {OPTIONAL_NAVIGATION_ENTRIES.map((entry) => {
              const Icon = NAVIGATION_ENTRY_ICONS[entry];
              const label = t(String(NAVIGATION_ENTRY_LABELS[entry]));
              return (
                <MenuCheckboxItem
                  key={entry}
                  indicatorPlacement="end"
                  checked={!hidden.includes(entry)}
                  onCheckedChange={(checked) =>
                    setHidden((current) =>
                      checked ? current.filter((value) => value !== entry) : [...current, entry],
                    )
                  }
                >
                  <span className="flex items-center gap-2">
                    <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>{label}</span>
                  </span>
                </MenuCheckboxItem>
              );
            })}
          </MenuPopup>
        </Menu>
        </div>
      }
    />
  );
}
