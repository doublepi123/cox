import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { databaseReclaimMinutes, type DatabaseStorageStatus } from "@t3tools/contracts/settings";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { formatFixed } from "../../lib/formatBytes";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const formatGiB = (bytes: number) => `${formatFixed(bytes / 1024 ** 3, 1)} GiB`;

/** Offers to reclaim the space on every machine whose database still holds at least 1 GiB of freed pages. */
export function DatabaseStorageNotice({
  environments,
}: {
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const { t } = useTranslation();
  const recommendations = useAtomValue(
    serverEnvironment.databaseCompactionRecommendations(
      JSON.stringify(environments.map((environment) => environment.environmentId)),
    ),
  );
  const { copyToClipboard } = useCopyToClipboard({ target: "command" });
  if (recommendations.length === 0) return null;
  return (
    <SettingsSection id="storage-database" title={t("Database")}>
      <SettingsRow
        title={t("Reclaim freed database space")}
        description={
          recommendations.every((recommendation) => recommendation.reclaimable)
            ? t("These databases still hold space freed by history cleanup.")
            : t(
                "These databases still hold space freed by history cleanup. If a machine shows a command, run it there. It restarts the background service. Quit the desktop app first if it hosts the environment.",
              )
        }
      />
      {recommendations.map(({ environmentId, status, reclaimable }) => {
        const label =
          environments.find((environment) => environment.environmentId === environmentId)?.label ??
          environmentId;
        return reclaimable ? (
          <ReclaimRow
            key={environmentId}
            environmentId={environmentId}
            label={label}
            status={status}
          />
        ) : (
          <SettingsRow
            key={environmentId}
            title={t("{amount} on {environment}", {
              amount: formatGiB(status.reclaimableBytes),
              environment: label,
            })}
            description={<code className="select-text break-all">{status.compactCommand}</code>}
            control={
              <Button
                variant="outline"
                size="xs"
                onClick={() => copyToClipboard(status.compactCommand, undefined)}
              >
                {t("Copy command")}
              </Button>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function ReclaimRow({
  environmentId,
  label,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: DatabaseStorageStatus;
}) {
  const { t } = useTranslation();
  const reclaim = useAtomCommand(serverEnvironment.reclaimDatabaseSpace);
  const [confirming, setConfirming] = useState(false);
  const [requested, setRequested] = useState(false);
  // A failed repair reports back after the restart, which ends the wait.
  const restarting = requested && status.reclaimFailure === undefined;
  const minutes = databaseReclaimMinutes(status);
  const amount = formatGiB(status.reclaimableBytes);
  const start = async () => {
    setConfirming(false);
    setRequested(true);
    const result = await reclaim({ environmentId, input: {} });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: t("Reclaiming {amount} on {environment}", { amount, environment: label }),
        description: t("Cox there restarts and is back in about {minutes} min.", { minutes }),
      });
      return;
    }
    setRequested(false);
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: t("Could not reclaim space on {environment}", { environment: label }),
      description: thrownErrorMessage(error, t("An error occurred.")),
    });
  };
  return (
    <SettingsRow
      title={t("{amount} on {environment}", { amount, environment: label })}
      description={
        status.reclaimFailure !== undefined
          ? t("The last attempt failed: {reason}", { reason: status.reclaimFailure })
          : status.incrementalVacuumEnabled
            ? t(
                "Shrinks on its own over time. Reclaiming it now restarts Cox there. It will be offline for about {minutes} min.",
                { minutes },
              )
            : t("Restarts Cox there. It will be offline for about {minutes} min.", { minutes })
      }
      control={
        <>
          <Button
            variant="outline"
            size="xs"
            disabled={restarting}
            onClick={() => setConfirming(true)}
          >
            {restarting ? t("Restarting…") : t("Reclaim")}
          </Button>
          <AlertDialog open={confirming} onOpenChange={setConfirming}>
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t("Reclaim {amount} on {environment}?", { amount, environment: label })}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {t(
                    "Cox on {environment} stops, rebuilds its database, and starts again. It will be offline for about {minutes} min. Running agents stop when it restarts.",
                    { environment: label, minutes },
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" />}>
                  {t("Cancel")}
                </AlertDialogClose>
                <Button onClick={() => void start()}>{t("Restart and reclaim")}</Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        </>
      }
    />
  );
}
