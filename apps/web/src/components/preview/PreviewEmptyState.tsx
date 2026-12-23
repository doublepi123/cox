import { useTranslation } from "../../i18n";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Globe, History, RadioTower, Search } from "lucide-react";

import type { BrowserHistoryEntry } from "~/browserHistoryStore";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { DiscoveryList } from "../ui/discovery-list";

import { PreviewLocalServerCard } from "./PreviewLocalServerCard";
import { PreviewRecentUrlCard } from "./PreviewRecentUrlCard";
import type { PreviewableServer } from "./useDiscoveredLocalServers";
import { useDiscoveredLocalServers } from "./useDiscoveredLocalServers";

interface Props {
  threadRef: ScopedThreadRef;
  environmentId: EnvironmentId;
  configuredUrls?: ReadonlyArray<string> | undefined;
  recentEntries: ReadonlyArray<BrowserHistoryEntry>;
  disabled: boolean;
  onFocusAddress: () => void;
  onRemoveRecent: (url: string) => void;
  onOpenUrl: (url: string) => void;
}

interface ContentProps {
  threadRef: ScopedThreadRef;
  servers: ReadonlyArray<PreviewableServer>;
  recentEntries: ReadonlyArray<BrowserHistoryEntry>;
  disabled: boolean;
  onFocusAddress: () => void;
  onRemoveRecent: (url: string) => void;
  onOpenUrl: (url: string) => void;
}

export function PreviewEmptyState({
  threadRef,
  environmentId,
  configuredUrls,
  recentEntries,
  disabled,
  onFocusAddress,
  onRemoveRecent,
  onOpenUrl,
}: Props) {
  const servers = useDiscoveredLocalServers({
    environmentId,
    configuredUrls,
  });
  return (
    <PreviewEmptyStateContent
      threadRef={threadRef}
      servers={servers}
      recentEntries={recentEntries}
      disabled={disabled}
      onFocusAddress={onFocusAddress}
      onRemoveRecent={onRemoveRecent}
      onOpenUrl={onOpenUrl}
    />
  );
}

export function PreviewEmptyStateContent({
  threadRef,
  servers,
  recentEntries,
  disabled,
  onFocusAddress,
  onRemoveRecent,
  onOpenUrl,
}: ContentProps) {
  const { t } = useTranslation();
  const recents: BrowserHistoryEntry[] = [];
  for (const entry of recentEntries) {
    if (URL.canParse(entry.url)) recents.push(entry);
    if (recents.length === 8) break;
  }

  if (servers.length === 0 && recents.length === 0) {
    return (
      <div className="scrollbar-gutter-both h-full min-h-0 touch-pan-y overflow-y-auto overscroll-contain">
        <Empty layout="fill" size="compact">
          <EmptyMedia variant="icon">
            <Globe className="size-4.5 text-muted-foreground" />
          </EmptyMedia>
          <EmptyTitle>{t("No preview yet")}</EmptyTitle>
          <EmptyDescription>
            {t(
              "Type a URL above, or run a dev script. Local servers this thread starts will show up here automatically.",
            )}
          </EmptyDescription>
          <Button
            type="button"
            variant="outline"
            size="sm-touch"
            disabled={disabled}
            onClick={onFocusAddress}
          >
            <Search />
            {t("Search or enter URL")}
          </Button>
        </Empty>
      </div>
    );
  }

  return (
    <div className="scrollbar-gutter-both flex h-full min-h-0 touch-pan-y flex-col overflow-y-auto overscroll-contain px-3 py-5 sm:px-5 sm:py-8">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-4 sm:gap-6">
        {servers.length > 0 ? (
          <div className="flex flex-col gap-2 sm:gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <RadioTower className="size-4 shrink-0" />
              <h2 className="font-medium">{t("Local servers")}</h2>
            </div>
            <DiscoveryList>
              {servers.map((server) => (
                <PreviewLocalServerCard
                  key={`${server.host}:${server.port}`}
                  threadRef={threadRef}
                  server={server}
                  disabled={disabled}
                  onOpen={() => onOpenUrl(server.requestedUrl)}
                />
              ))}
            </DiscoveryList>
            <p className="px-1 text-xs text-muted-foreground">
              {t("Select a live local server to open it in this browser tab.")}
            </p>
          </div>
        ) : null}
        {recents.length > 0 ? (
          <div className="flex flex-col gap-2 sm:gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <History className="size-4 shrink-0" />
              <h2 className="font-medium">{t("Recently used")}</h2>
            </div>
            <DiscoveryList>
              {recents.map((entry) => (
                <PreviewRecentUrlCard
                  key={entry.url}
                  threadRef={threadRef}
                  entry={entry}
                  disabled={disabled}
                  onOpen={() => onOpenUrl(entry.url)}
                  onRemove={() => onRemoveRecent(entry.url)}
                />
              ))}
            </DiscoveryList>
          </div>
        ) : null}
      </div>
    </div>
  );
}
