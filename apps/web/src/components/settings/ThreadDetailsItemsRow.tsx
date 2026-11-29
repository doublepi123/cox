import { ArrowUpIcon, ChevronDownIcon } from "lucide-react";
import { useTranslation } from "../../i18n";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { ThreadDetailsItemsMenuItems } from "../chat/ThreadDetailsItemsMenu";
import {
  isDefaultThreadDetailsVisibility,
  resolveThreadDetailsVisibility,
  resolveThreadDetailsOrder,
  RESET_THREAD_DETAILS_ITEMS,
  THREAD_DETAILS_ITEMS,
} from "../chat/threadDetailsItems";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

export function ThreadDetailsItemsRow() {
  const { t } = useTranslation();
  const visibility = useClientSettings(resolveThreadDetailsVisibility);
  const storedOrder = useClientSettings((settings) => settings.threadDetailsOrder);
  const order = resolveThreadDetailsOrder(storedOrder);
  const enabled = THREAD_DETAILS_ITEMS.filter((item) => visibility[item.id]).length;
  return (
    <SettingsRow
      {...searchableSetting("thread-details-items")}
      description={t(
        "Choose what the thread details card shows. You can also right-click the card.",
      )}
      resetAction={
        isDefaultThreadDetailsVisibility(visibility) && storedOrder.length === 0 ? null : (
          <SettingResetButton
            label={t("thread details")}
            onClick={() => updateClientSettings(RESET_THREAD_DETAILS_ITEMS)}
          />
        )
      }
      control={
        <Menu>
          <span className="inline-flex min-w-0 w-full justify-between sm:w-40">
            <MenuTrigger
              render={
                <Button
                  fill
                  variant="outline"
                  size="sm"
                  aria-label={t("Thread details: {enabled} of {total} on", {
                    enabled,
                    total: THREAD_DETAILS_ITEMS.length,
                  })}
                />
              }
            >
              {t("{enabled} of {total} on", { enabled, total: THREAD_DETAILS_ITEMS.length })}
              <ChevronDownIcon aria-hidden />
            </MenuTrigger>
          </span>
          <MenuPopup align="end">
            <ThreadDetailsItemsMenuItems />
          </MenuPopup>
        </Menu>
      }
    >
      <details className="text-xs">
        <summary>{t("Section order")}</summary>
        <ol>
          {order.map((id, index) => (
            <li key={id} className="flex items-center justify-between">
              {t(THREAD_DETAILS_ITEMS.find((item) => item.id === id)?.label ?? id)}
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={index === 0}
                aria-label={t("Move up")}
                onClick={() => {
                  const next = [...order];
                  next.splice(index, 1);
                  next.splice(index - 1, 0, id);
                  void updateClientSettings({
                    threadDetailsOrder: [
                      ...next,
                      ...storedOrder.filter((item) => !order.some((section) => section === item)),
                    ],
                  });
                }}
              >
                <ArrowUpIcon />
              </Button>
            </li>
          ))}
        </ol>
      </details>
    </SettingsRow>
  );
}
