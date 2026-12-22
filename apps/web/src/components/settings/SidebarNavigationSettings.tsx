import { OPTIONAL_NAVIGATION_ENTRIES } from "@t3tools/client-runtime/navigation-entries";
import { useTranslation } from "../../i18n";
import { ChartNoAxesColumnIcon, ChevronDownIcon, CircleDotIcon, Undo2Icon } from "lucide-react";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SettingsRow } from "./settingsLayout";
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
        <>
          {t(
            "Choose which links appear in the sidebar. Settings always stays visible. Saved on this device.",
          )}
        </>
      }
      resetAction={
        hidden.length > 0 ? (
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={t("Show all navigation entries")}
            onClick={() => setHidden([])}
          >
            <Undo2Icon className="size-3" />
          </Button>
        ) : null
      }
      control={
        <div className="w-full min-w-0 @min-[32rem]/settings-row:w-44">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  fill
                  align="between"
                  className="min-h-11 @min-[32rem]/settings-row:min-h-7"
                  aria-label={t("Navigation entries: {enabled} of {total} on", {
                    enabled: visibleCount,
                    total: OPTIONAL_NAVIGATION_ENTRIES.length,
                  })}
                />
              }
            >
              <span className="min-w-0 flex-1 truncate text-start">
                {t("{enabled} of {total} on", {
                  enabled: visibleCount,
                  total: OPTIONAL_NAVIGATION_ENTRIES.length,
                })}
              </span>
              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
            </MenuTrigger>
            <MenuPopup align="end">
              {OPTIONAL_NAVIGATION_ENTRIES.map((entry) => {
                const Icon = NAVIGATION_ENTRY_ICONS[entry];
                const label = t(
                  entry === "pullRequests"
                    ? "Pull requests"
                    : entry === "issues"
                      ? "Issues"
                      : "Usage",
                );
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
