import type { DesktopBrowserLinkSetup, DesktopBrowserLinkStatus } from "@t3tools/contracts";
import { ChevronDownIcon, Globe2, GlobeIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Group } from "../ui/group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface LinkedChromeBrowserToggle {
  readonly open: boolean;
  readonly opening?: boolean | undefined;
  readonly shortcutLabel?: string | null | undefined;
  readonly onToggle: () => void;
}

export interface LinkedChromeButtonProps {
  readonly threadId: string;
  readonly browserToggle?: LinkedChromeBrowserToggle | undefined;
}

export function LinkedChromeButton({ threadId, browserToggle }: LinkedChromeButtonProps) {
  const { t } = useTranslation();
  const bridge = window.coxDesktop;
  const startBrowserLink = bridge?.startBrowserLink;
  const readStatus = bridge?.browserLinkStatus;
  const revokeBrowserLink = bridge?.revokeBrowserLink;
  const openExtensionFolder = bridge?.openBrowserLinkExtensionFolder;
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState<DesktopBrowserLinkSetup | null>(null);
  const [status, setStatus] = useState<DesktopBrowserLinkStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState<"endpoint" | "code" | null>(null);

  useEffect(() => {
    if (!open || !readStatus) return;
    let disposed = false;
    const refresh = () => {
      void readStatus(threadId).then(
        (next) => {
          if (disposed) return;
          setStatus((current) =>
            current?.paired === next.paired && current.origin === next.origin ? current : next,
          );
          setStatusError(null);
          if (next.paired) {
            setSetup(null);
            setCopied(null);
            setNotice(null);
          } else if (setup?.localPair && next.localPairPending === false) {
            setSetup(null);
            setNotice(t("Local pairing ended. Start again to reconnect."));
          }
        },
        () => {
          if (!disposed) setStatusError(t("Could not check Linked Chrome status."));
        },
      );
    };
    refresh();
    const timer = window.setInterval(refresh, 1_200);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [open, readStatus, setup?.localPair, t, threadId]);

  if (!startBrowserLink) return null;

  const perform = (operation: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    void operation().then(
      () => setBusy(false),
      (failure: unknown) => {
        setError(
          failure instanceof Error && failure.message
            ? failure.message
            : t("Linked Chrome action failed."),
        );
        setBusy(false);
      },
    );
  };

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setOpen(true);
      return;
    }
    setOpen(false);
    setError(null);
    setStatusError(null);
    setCopied(null);
    setNotice(null);
    if (setup !== null && !status?.paired) {
      setSetup(null);
      if (revokeBrowserLink) {
        void revokeBrowserLink(threadId).catch(() => {});
      }
    }
  };

  const copyField = async (field: "endpoint" | "code", value: string, label: string) => {
    setError(null);
    const didCopy = await writeTextToClipboard(value, label).catch(() => false);
    if (!didCopy) {
      setCopied(null);
      setError(t("Failed to copy {label}", { label }));
      return;
    }
    setCopied(field);
  };

  const generatePairingCode = (local = false) => {
    void perform(async () => {
      const next = bridge?.startLocalBrowserLink
        ? await (local
            ? bridge.startLocalBrowserLink(threadId)
            : startBrowserLink(threadId, "manual"))
        : await startBrowserLink(threadId);
      if (!next) {
        setSetup(null);
        setCopied(null);
        setNotice(t("Pairing was cancelled."));
        return;
      }
      setSetup(next);
      setCopied(null);
      setNotice(null);
    });
  };

  const revoke = () => {
    void perform(async () => {
      if (revokeBrowserLink) await revokeBrowserLink(threadId);
      setSetup(null);
      setStatus({ paired: false, origin: null });
      setStatusError(null);
      setCopied(null);
      setNotice(t("Chrome link reset."));
    });
  };

  const showExtensionFolder = () => {
    void perform(async () => {
      if (!openExtensionFolder) {
        setError(t("The extension folder could not be opened."));
        return;
      }
      await openExtensionFolder(threadId);
    });
  };

  const paired = status?.paired ?? false;
  const origin = status?.origin ?? null;
  const splitControl = browserToggle ? (
    <Group data-browser-split="">
      <SharedTooltipTrigger
        side="bottom"
        label={
          browserToggle.shortcutLabel
            ? t("{label} ({shortcut})", {
                label: t("Browser"),
                shortcut: browserToggle.shortcutLabel,
              })
            : t("Browser")
        }
        render={
          <Button
            variant={browserToggle.open ? "secondary" : "ghost-muted"}
            size="sidebar-trigger"
            aria-label={t("Browser")}
            aria-pressed={browserToggle.open}
            aria-busy={browserToggle.opening || undefined}
            disabled={browserToggle.opening}
            onClick={() => browserToggle.onToggle()}
            data-browser-toggle
          />
        }
      >
        <Globe2 aria-hidden />
      </SharedTooltipTrigger>
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t("Linked Chrome")}
              title={t("Linked Chrome")}
              data-linked-chrome-menu=""
            />
          }
        >
          <ChevronDownIcon aria-hidden className="size-3" />
        </MenuTrigger>
        <MenuPopup align="end" side="bottom" width="compact">
          <MenuItem onClick={() => setOpen(true)}>
            <GlobeIcon aria-hidden />
            <span>{t("Linked Chrome")}</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </Group>
  ) : (
    <span className="inline-flex [-webkit-app-region:no-drag]">
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("Linked Chrome")}
            title={t("Linked Chrome")}
            data-linked-chrome-toggle=""
          />
        }
      >
        <GlobeIcon className="size-4" />
      </DialogTrigger>
    </span>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {splitControl}
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{t("Linked Chrome")}</DialogTitle>
          <DialogDescription>
            {t(
              "Share a single existing Chrome tab with this thread. Navigation ends sharing. Approve each click and file in Chrome.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3 text-sm">
            {origin ? (
              <div className="space-y-1">
                <p role="status">{t("Shared Chrome site: {origin}", { origin })}</p>
                <p className="text-muted-foreground">
                  {t(
                    "Only the selected tab and its shared site origin are available to Cox. Other origins and pages remain private.",
                  )}
                </p>
              </div>
            ) : paired ? (
              <p role="status">
                {t(
                  "Paired. Select your tab in Chrome, then choose Share this tab from the Cox Linked Browser extension.",
                )}
              </p>
            ) : setup?.localPair ? (
              <p role="status">
                {t(
                  "Open Cox Linked Browser in Chrome within five minutes. Choose Trust and pair with local Cox the first time. Share a tab separately.",
                )}
              </p>
            ) : setup ? (
              <p role="status">{t("Waiting for Chrome to pair with this one-time code.")}</p>
            ) : (
              <p role="status">{t("Not paired.")}</p>
            )}
            {statusError ? (
              <p role="alert" className="text-destructive">
                {statusError}
              </p>
            ) : null}
            {!paired && !origin && !setup?.localPair ? (
              <section className="space-y-1.5">
                <h3 className="font-medium">{t("Setup steps")}</h3>
                <ol className="list-decimal space-y-1 ps-5 text-muted-foreground">
                  <li>
                    {t(
                      "First install the bundled extension: open chrome://extensions, turn on Developer mode, then Load unpacked and select the opened folder.",
                    )}
                  </li>
                  {bridge?.startLocalBrowserLink && !setup ? (
                    <li>
                      {t("Choose Pair with local Chrome, then open Cox Linked Browser in Chrome.")}
                    </li>
                  ) : (
                    <li>
                      {t(
                        "In Chrome, open Cox Linked Browser. Paste the endpoint and one-time code shown here, then pair and share the tab you selected.",
                      )}
                    </li>
                  )}
                  <li>{t("Select the tab to share and choose Share this tab.")}</li>
                  <li>
                    {t(
                      "Approve each click and file in Chrome. Sharing ends when you navigate to another origin or close the tab.",
                    )}
                  </li>
                </ol>
              </section>
            ) : null}
            {setup?.localPair ? (
              <Button variant="outline" onClick={() => setSetup({ ...setup, localPair: false })}>
                {t("Use a pairing code instead")}
              </Button>
            ) : setup ? (
              <div className="space-y-3">
                <div className="space-y-1">
                  <span className="block">{t("Cox endpoint")}</span>
                  <div className="flex items-center gap-2">
                    <input
                      className="block min-w-0 flex-1 rounded border bg-transparent p-2"
                      readOnly
                      aria-label={t("Cox endpoint")}
                      value={setup.endpoint}
                      onFocus={(event) => event.currentTarget.select()}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={copied === "endpoint" ? t("Copied") : t("Copy Cox endpoint")}
                      onClick={() => void copyField("endpoint", setup.endpoint, t("Cox endpoint"))}
                    >
                      {copied === "endpoint" ? t("Copied") : t("Copy")}
                    </Button>
                  </div>
                </div>
                <div className="space-y-1">
                  <span className="block">{t("One-time code")}</span>
                  <div className="flex items-center gap-2">
                    <input
                      className="block min-w-0 flex-1 rounded border bg-transparent p-2"
                      readOnly
                      aria-label={t("One-time code")}
                      value={setup.pairingCode}
                      onFocus={(event) => event.currentTarget.select()}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={copied === "code" ? t("Copied") : t("Copy one-time code")}
                      onClick={() => void copyField("code", setup.pairingCode, t("One-time code"))}
                    >
                      {copied === "code" ? t("Copied") : t("Copy")}
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}
            <p className="text-muted-foreground">
              {t(
                "Same-origin continuation is off by default. When you turn it on in the Cox Linked Browser popup, Cox can keep working in this tab after navigating within the same origin. Sign-in state and cookies are not shared with other origins or pages.",
              )}
            </p>
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
            {notice ? <p aria-live="polite">{notice}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={showExtensionFolder}>
            {t("Show extension folder")}
          </Button>
          {paired || setup ? (
            <Button variant="outline" disabled={busy} onClick={revoke}>
              {t("Revoke Chrome link")}
            </Button>
          ) : (
            <>
              <Button
                variant={bridge?.startLocalBrowserLink ? "outline" : "default"}
                disabled={busy}
                onClick={() => generatePairingCode()}
              >
                {t("Generate pairing code")}
              </Button>
              {bridge?.startLocalBrowserLink ? (
                <Button disabled={busy} onClick={() => generatePairingCode(true)}>
                  {t("Pair with local Chrome")}
                </Button>
              ) : null}
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
