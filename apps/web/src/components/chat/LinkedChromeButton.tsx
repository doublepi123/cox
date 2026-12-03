import type { DesktopBrowserLinkSetup, DesktopBrowserLinkStatus } from "@t3tools/contracts";
import { GlobeIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";

export function LinkedChromeButton({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  const bridge = window.coxDesktop;
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState<DesktopBrowserLinkSetup | null>(null);
  const [status, setStatus] = useState<DesktopBrowserLinkStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !bridge?.browserLinkStatus) return;
    let disposed = false;
    const refresh = () => {
      void bridge.browserLinkStatus?.(threadId).then(
        (next) => {
          if (!disposed) {
            setStatus(next);
            if (next.paired) setSetup(null);
          }
        },
        () => {},
      );
    };
    refresh();
    const timer = window.setInterval(refresh, 1_200);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [bridge, open, threadId]);

  if (!bridge?.startBrowserLink) return null;

  const perform = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setBusy(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <span className="inline-flex [-webkit-app-region:no-drag]">
        <DialogTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("Linked Chrome")}
              title={t("Linked Chrome")}
            />
          }
        >
          <GlobeIcon className="size-4" />
        </DialogTrigger>
      </span>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{t("Linked Chrome")}</DialogTitle>
          <DialogDescription>
            {t(
              "Share a single existing Chrome tab with this thread. Navigation ends sharing. Approve each click and file in Chrome.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-6 pb-4 text-sm">
          {status?.origin ? (
            <p role="status">{t("Shared Chrome site: {origin}", { origin: status.origin })}</p>
          ) : status?.paired ? (
            <p role="status">
              {t(
                "Paired. Select your tab in Chrome, then choose Share this tab from the Cox Linked Browser extension.",
              )}
            </p>
          ) : (
            <p>
              {t(
                "First install the bundled extension: open chrome://extensions, turn on Developer mode, then Load unpacked and select the opened folder.",
              )}
            </p>
          )}
          {setup ? (
            <div className="space-y-3">
              <p>
                {t(
                  "In Chrome, open Cox Linked Browser. Paste the endpoint and one-time code shown here, then pair and share the tab you selected.",
                )}
              </p>
              <label className="block">
                {t("Cox endpoint")}
                <input
                  className="block w-full rounded border bg-transparent p-2"
                  readOnly
                  value={setup.endpoint}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
              <label className="block">
                {t("One-time code")}
                <input
                  className="block w-full rounded border bg-transparent p-2"
                  readOnly
                  value={setup.pairingCode}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void perform(async () => bridge.openBrowserLinkExtensionFolder?.(threadId))
            }
          >
            {t("Show extension folder")}
          </Button>
          {status?.paired || setup ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await bridge.revokeBrowserLink?.(threadId);
                  setSetup(null);
                  setStatus(null);
                })
              }
            >
              {t("Revoke Chrome link")}
            </Button>
          ) : (
            <Button
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  setSetup((await bridge.startBrowserLink?.(threadId)) ?? null);
                })
              }
            >
              {t("Generate pairing code")}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
