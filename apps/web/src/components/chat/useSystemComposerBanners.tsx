import type { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEffect, useState } from "react";
import { NoticeText, type ComposerBannerStackItem } from "./ComposerBannerStack";
import { environmentCatalog } from "../../connection/catalog";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";
import { useTranslation } from "../../i18n";

export type EnvironmentUnavailableState = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: EnvironmentConnectionPresentation;
};

interface SystemComposerBannersInput {
  readonly activeEnvironment: EnvironmentPresentation | null;
  readonly activeEnvironmentUnavailable: boolean;
  readonly activeEnvironmentUnavailableState: EnvironmentUnavailableState | null;
  readonly activeThreadEnvironmentId: EnvironmentId | null;
  readonly serverConfig: EnvironmentPresentation["serverConfig"] | null;
  readonly hasMultipleRegisteredEnvironments: boolean;
}

const RECONNECT_NOTICE_DELAY_MS = 1_000;

export function useSystemComposerBanners(input: SystemComposerBannersInput) {
  const { t } = useTranslation();
  const retry = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const environmentId = input.activeThreadEnvironmentId;
  const connection = input.activeEnvironmentUnavailable
    ? (input.activeEnvironmentUnavailableState?.connection ?? input.activeEnvironment?.connection)
    : undefined;
  const reconnecting =
    input.activeEnvironmentUnavailable &&
    environmentId !== null &&
    connection?.phase === "reconnecting";
  const [showReconnecting, setShowReconnecting] = useState(false);
  useEffect(() => {
    if (!reconnecting) {
      setShowReconnecting(false);
      return;
    }
    setShowReconnecting(false);
    const timer = window.setTimeout(() => setShowReconnecting(true), RECONNECT_NOTICE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [reconnecting, environmentId]);
  const banners: ComposerBannerStackItem[] = [];
  if (input.activeEnvironmentUnavailable && environmentId) {
    if (connection?.phase === "connected") return banners;
    if (connection?.phase === "reconnecting") {
      const description = connection.error ?? undefined;
      banners.push({
        id: "local-connection",
        variant: "warning",
        muted: true,
        hidden: !showReconnecting,
        group: "environment",
        icon: null,
        width: "fill",
        title: "",
        row: (
          <ComposerBanner.Row>
            <ComposerBanner.Content className="min-w-0">
              <NoticeText
                detailsLabel={t("Notice details")}
                details={
                  <span className="block whitespace-normal break-words">
                    <span>
                      {t(
                        "Connection interrupted. Reconnecting automatically. Your draft stays here until you send it.",
                      )}
                    </span>
                    {description ? (
                      <span className="mt-1 block text-muted-foreground">{description}</span>
                    ) : null}
                  </span>
                }
                className="min-w-0 grow truncate font-normal text-muted-foreground"
              >
                {t("Reconnecting")}
              </NoticeText>
            </ComposerBanner.Content>
            <ComposerBanner.Actions className="min-w-14 sm:min-w-12">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  void retry(environmentId);
                }}
              >
                {t("Reconnect")}
              </Button>
            </ComposerBanner.Actions>
          </ComposerBanner.Row>
        ),
      });
      return banners;
    }
    const connecting = connection?.phase === "connecting";
    const message = connecting
      ? "Connecting to the server..."
      : connection?.phase === "offline"
        ? "Connection paused while the browser reports offline."
        : connection?.phase === "unsupported"
          ? "The client and server are not compatible. Reload or update Cox."
          : "Unable to connect to the server. Check that Cox is running.";
    const title = t(message);
    const description = connection?.error ?? undefined;
    banners.push({
      id: "local-connection",
      variant: connecting ? "info" : "warning",
      group: "environment",
      icon: null,
      width: "fill",
      title,
      description,
      row: (
        <ComposerBanner.Row>
          <ComposerBanner.Icon className="h-(--composer-banner-icon-column) self-start" />
          <ComposerBanner.Content className="min-w-0">
            <NoticeText
              detailsLabel={t("Notice details")}
              className="min-w-0 grow font-medium leading-7 whitespace-normal break-words sm:truncate sm:leading-6"
            >
              <span>{title}</span>
              {description ? (
                <span className="ms-1 font-normal text-muted-foreground @max-[400px]:sr-only">
                  {description}
                </span>
              ) : null}
            </NoticeText>
          </ComposerBanner.Content>
          <ComposerBanner.Actions className="min-w-14 sm:min-w-12">
            <Button
              size="xs"
              variant="outline"
              disabled={connecting}
              onClick={() => {
                void retry(environmentId);
              }}
            >
              {t("Reconnect")}
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      ),
    });
  }
  return banners;
}
