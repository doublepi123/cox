import { useEffect, useState } from "react";

import { requestApplicationReconnect } from "../../connection/platform";
import { useTranslation } from "../../i18n";

const SHOW_AFTER_MS = 400;

function DelayedConnectionStatus({ showReconnecting }: { readonly showReconnecting: boolean }) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), SHOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex justify-center px-2 sm:hidden">
      <div
        role="status"
        className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-border bg-background/95 px-3 py-1.5 text-xs shadow-sm"
      >
        <span>{t(showReconnecting ? "Reconnecting" : "Syncing missed events...")}</span>
        <button
          type="button"
          className="shrink-0 rounded-full px-2 py-1 font-medium text-primary hover:bg-accent"
          onClick={requestApplicationReconnect}
        >
          {t("Retry now")}
        </button>
      </div>
    </div>
  );
}

export function MobileConnectionBanner({
  reconnecting,
  syncing,
  localConnectionBannerVisible,
}: {
  readonly reconnecting: boolean;
  readonly syncing: boolean;
  readonly localConnectionBannerVisible: boolean;
}) {
  const showReconnecting = reconnecting && !localConnectionBannerVisible;
  const showSyncing = syncing && !localConnectionBannerVisible && !showReconnecting;
  if (!showReconnecting && !showSyncing) return null;
  return <DelayedConnectionStatus showReconnecting={showReconnecting} />;
}
