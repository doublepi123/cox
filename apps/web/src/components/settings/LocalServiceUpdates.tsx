import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts";
import { primaryServerConfigAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useLocalServiceUpdate } from "../../hooks/useLocalServiceUpdate";
import { localServiceUpdateSupported } from "./localServiceUpdateSupport";
import { useTranslation } from "../../i18n";
import { DesktopUpdateProgress } from "../DesktopUpdateProgress";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

export function LocalServiceUpdates() {
  const { t } = useTranslation();
  const config = useAtomValue(primaryServerConfigAtom);
  const environmentId = config?.environment.environmentId ?? null;
  const supported = localServiceUpdateSupported(config?.environment);
  const permitted = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const updates = useLocalServiceUpdate(supported && permitted);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [backupDatabase, setBackupDatabase] = useState(false);
  const state = updates.state;
  if (!supported || !permitted) return null;
  if (state?.supported === false) return null;
  if (!state)
    return updates.error ? (
      <SettingsSection title={t("Current service")}>
        <SettingsRow
          {...searchableSetting("local-service-update")}
          title={t("Cox service updates")}
          description={t(updates.error)}
          control={
            <Button size="sm" disabled={updates.busy} onClick={() => void updates.reload()}>
              {t("Retry")}
            </Button>
          }
        />
      </SettingsSection>
    ) : null;
  const busy = updates.busy || ["checking", "downloading", "restarting"].includes(state.status);
  const canDownload =
    !state.checkOnly && (state.status === "available" || state.status === "error");
  const checkButton = (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => {
        setBackupDatabase(false);
        void updates.check();
      }}
    >
      {t(state.status === "checking" ? "Checking for updates…" : "Check for updates")}
    </Button>
  );
  const description = updates.error
    ? t(updates.error)
    : state.status === "checking"
      ? t("Checking for updates…")
      : state.status === "downloading"
        ? state.progress
          ? t("Downloading and verifying Cox. Current tasks will not be interrupted.")
          : t("Preparing the update and saving backups…")
        : state.status === "restarting"
          ? t("Restarting Cox. This page will reconnect when it is ready.")
          : state.status === "ready"
            ? state.message !== null
              ? t(state.message)
              : t("Cox {version} is ready. Restart to finish updating.", {
                  version: state.latestVersion ?? "",
                })
            : state.status === "available"
              ? t("Cox {version} is available.", { version: state.latestVersion ?? "" })
              : state.status === "error"
                ? state.message
                : state.status === "idle" && state.latestVersion
                  ? t("Cox is up to date.")
                  : t("Update the local Cox service from its official npm release.");

  return (
    <SettingsSection title={t("Current service")}>
      <SettingsRow
        {...searchableSetting("local-service-update")}
        title={t("Cox service updates")}
        description={description}
        control={
          state.status === "ready" ? (
            <Button size="sm" disabled={busy} onClick={() => setConfirmOpen(true)}>
              {t("Restart and update")}
            </Button>
          ) : canDownload ? (
            <div className="flex flex-wrap gap-2">
              {checkButton}
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void updates.download(backupDatabase)}
              >
                {t(state.status === "error" ? "Retry" : "Download update")}
              </Button>
            </div>
          ) : (
            checkButton
          )
        }
      >
        {state.checkOnly && state.status === "available" ? (
          <p className="text-xs text-muted-foreground">
            {t("Stop Cox, run the npm upgrade, then start it again.")}{" "}
            <code className="break-words">npm install --global @doublepi123/cox@latest</code>
          </p>
        ) : null}
        {canDownload ? (
          <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2.5 text-sm">
            <Checkbox
              aria-label={t("Back up the database before this update")}
              checked={backupDatabase}
              disabled={busy}
              onCheckedChange={setBackupDatabase}
            />
            {t("Back up the database before this update")}
          </label>
        ) : null}
        {state.progress ? <DesktopUpdateProgress progress={state.progress} /> : null}
        {state.backup ? (
          <p className="text-xs text-muted-foreground">
            {state.backup.database
              ? t("A database and settings backup is kept before restart.")
              : t("A settings backup is kept before restart.")}
          </p>
        ) : null}
      </SettingsRow>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Restart and update Cox?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "Cox will briefly disconnect and interrupt active agent turns. If the new version does not become healthy, the previous service will be restored.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="bare">
            <AlertDialogClose render={<Button variant="outline" />}>{t("Cancel")}</AlertDialogClose>
            <Button
              onClick={() => {
                setConfirmOpen(false);
                void updates.apply();
              }}
            >
              {t("Restart and update")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}
