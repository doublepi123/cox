import type { ScopedThreadRef } from "@t3tools/contracts";
import { useTranslation } from "../../i18n";
import { DiscoveryListRow } from "../ui/discovery-list";

import { PreviewFaviconIcon } from "./PreviewFaviconIcon";
import type { PreviewableServer } from "./useDiscoveredLocalServers";

interface Props {
  threadRef: ScopedThreadRef;
  server: PreviewableServer;
  disabled: boolean;
  onOpen: () => void;
}

export function PreviewLocalServerCard({ threadRef, server, disabled, onOpen }: Props) {
  const { t } = useTranslation();
  const subtitle = server.processName ?? t("Listening");
  return (
    <DiscoveryListRow
      disabled={disabled}
      onClick={onOpen}
      icon={<PreviewFaviconIcon threadRef={threadRef} url={server.requestedUrl} />}
      title={subtitle}
      description={`${server.host}:${server.port}`}
    />
  );
}
