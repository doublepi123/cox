import { useTranslation } from "../../i18n";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useState } from "react";

import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  unlockNotificationAudio,
} from "../../threadNotifications";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function NotificationSettings() {
  const { t } = useTranslation();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const onlyWhenNeeded = useScopedSettings((settings) => settings.notificationsOnlyWhenNeeded);
  const updateSettings = useUpdateScopedSettings();
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  return (
    <>
      <SettingsRow
        {...searchableSetting("thread-notifications")}
        description={t(
          permissionMessage ??
            "System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while Cox is open.",
        )}
        control={
          <Select
            value={mode}
            disabled={requesting}
            onValueChange={async (value) => {
              if (
                value !== "off" &&
                value !== "notifications" &&
                value !== "sound" &&
                value !== "notifications-and-sound"
              )
                return;
              setPermissionMessage(null);
              if (hasNotificationSound(value)) unlockNotificationAudio();
              if (hasDesktopNotifications(value)) {
                if (typeof Notification === "undefined" || !window.isSecureContext) {
                  setPermissionMessage(
                    "Notifications need a supported browser on localhost or HTTPS. Sound only is still available.",
                  );
                  return;
                }
                setRequesting(true);
                const permission = await settlePromise(() => Notification.requestPermission());
                setRequesting(false);
                if (permission._tag === "Failure") {
                  setPermissionMessage(
                    "Notifications are unavailable in this browser. Sound only is still available.",
                  );
                  return;
                }
                if (permission.value !== "granted") {
                  setPermissionMessage(
                    "Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.",
                  );
                  return;
                }
              }
              updateSettings({ notificationMode: value });
            }}
          >
            <div className="min-w-0 w-full sm:w-56">
              <SelectTrigger fill size="sm" aria-label={t("Thread notifications")}>
                <SelectValue>{t(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
              </SelectTrigger>
            </div>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
                <SelectItem key={value} hideIndicator value={value}>
                  {t(label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...searchableSetting("notifications-only-when-needed")}
        description={t("Approvals, questions and failures. Finished turns stay quiet.")}
        control={
          <Switch
            checked={onlyWhenNeeded}
            disabled={mode === "off"}
            onCheckedChange={(checked) => updateSettings({ notificationsOnlyWhenNeeded: checked })}
            aria-label={t("Only when a thread needs you")}
          />
        }
      />
    </>
  );
}

export function DeviceNotificationsSection() {
  const { t } = useTranslation();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsSection id="notifications" title={t("This device")}>
      <NotificationSettings />
      <SettingsRow
        {...searchableSetting("in-app-notifications")}
        description={t(
          "Show a toast when another thread finishes, fails, or needs input or approval while this app has focus.",
        )}
        control={
          <Switch
            checked={settings.inAppNotificationsEnabled}
            onCheckedChange={(checked) => updateSettings({ inAppNotificationsEnabled: checked })}
            aria-label={t("In-app notifications")}
          />
        }
      />
    </SettingsSection>
  );
}
