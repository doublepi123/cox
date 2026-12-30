import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import type { AssetResource, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  clampHtmlRenderFitHeight,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_FULLSCREEN_PARAM,
  HTML_RENDER_MAX_FIT_HEIGHT,
  HTML_RENDER_SELECTION_PARAM,
  htmlRenderFileName,
  htmlRenderFitHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { DownloadIcon, Maximize2Icon, RefreshCwIcon } from "lucide-react";
import { type ComponentProps, useEffect, useState } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { useOpenAssetUrlState } from "~/assets/openAssetUrl";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { downloadBlob } from "../media/mediaContent";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

import { readRenderHeights, rememberRenderHeight, renderHeightKey } from "./htmlRenderHeights";
import { HtmlRenderDialog } from "./HtmlRenderDialog";
import { observeResize } from "~/lib/observeResize";

const MIN_URL_LIFE_MS = 5 * 60_000;

function previewSrc(url: string, fullscreen: boolean) {
  const src = new URL(url, window.location.href);
  src.searchParams.set(HTML_RENDER_SELECTION_PARAM, "");
  if (fullscreen) src.searchParams.set(HTML_RENDER_FULLSCREEN_PARAM, "");
  return src.href;
}

/** The full-screen page. One that a dropped connection left unfinished loads again afterwards. */
function ExpandedHtmlRender(
  props: Omit<ComponentProps<typeof HtmlRenderDialog>, "onComplete"> & {
    readonly environmentId: EnvironmentId;
    readonly resource: AssetResource;
  },
) {
  const { environmentId, resource, ...dialog } = props;
  const { assetUrl, reconnects } = useOpenAssetUrlState(environmentId, resource);
  const [page, setPage] = useState({ src: props.src, reconnects });
  const [completeSrc, setCompleteSrc] = useState<string | null>(null);
  if (page.reconnects !== reconnects && page.src !== completeSrc && assetUrl._tag === "Success") {
    setPage({ src: previewSrc(assetUrl.url, true), reconnects });
  }
  return (
    <HtmlRenderDialog {...dialog} src={page.src} onComplete={() => setCompleteSrc(page.src)} />
  );
}

export function HtmlRenderFrame(props: {
  readonly onAskInSideChat?: ((text: string) => boolean) | undefined;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const { t } = useTranslation();
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  const [contentHeight, setContentHeight] = useState<number>();
  const [remembered] = useState(readRenderHeights);
  const knownHeight =
    contentHeight ?? remembered.get(renderHeightKey(props.environmentId, attachmentId, width));
  const height = htmlRenderFitHeight(props.htmlRender, width, knownHeight);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  // The frame keeps the first URL it loads, so later mints do not reload the page.
  const [loaded, setLoaded] = useState<{ src: string; expiresAt: number } | null>(null);
  const assetUrl = useLongLivedAssetUrl(loaded === null ? props.environmentId : null, resource);
  if (loaded === null && assetUrl._tag === "Success") {
    setLoaded({ src: assetUrl.url, expiresAt: assetUrl.expiresAt });
  }
  const src = loaded?.src ?? null;
  const failed = loaded === null && assetUrl._tag === "Failure";
  const refresh = useAssetUrlRefresh(props.environmentId, resource);
  const downloadUrl = useAssetUrlRefresh(props.environmentId, {
    ...resource,
    disposition: "attachment",
  });
  const [busy, setBusy] = useState(false);
  const [generation, setGeneration] = useState(0);
  const recover = async (download: boolean) => {
    if (busy) return;
    setBusy(true);
    const perform = async () => {
      const url = await (download ? downloadUrl() : refresh());
      if (!url) throw new Error(t("Reconnect to the environment and try again."));
      if (download) {
        const response = await fetch(url, { redirect: "error" });
        if (!response.ok) throw new Error(t("Page unavailable"));
        downloadBlob(await response.blob(), fileName);
      } else {
        setLoaded({ src: url, expiresAt: 0 });
        setGeneration((value) => value + 1);
      }
    };
    await perform()
      .catch(() => {
        toastManager.add({
          type: "error",
          title: download ? t("Could not save file") : t("Page unavailable"),
          description: t("Reconnect to the environment and try again."),
        });
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const { onFullscreenChange } = props;
  // Tied to the viewer's lifetime: unmounting while expanded must still release
  // the timeline's follow pin, which a close handler alone never reaches.
  const expanded = expandedSrc !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the parent's fullscreen pin while expanded and releases it on collapse or unmount
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);

  return (
    <div ref={observeBox} className="group/html-render relative">
      <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {fileName}
        </span>
        {failed ? null : (
          <Button
            disabled={busy}
            aria-label={t("Download")}
            variant="ghost"
            size="icon-xs-touch"
            onClick={() => void recover(true)}
          >
            <DownloadIcon />
          </Button>
        )}
        {failed ? null : (
          <Button
            disabled={busy}
            aria-label={t("Reload")}
            variant="ghost"
            size="icon-xs-touch"
            onClick={() => void recover(false)}
          >
            <RefreshCwIcon />
          </Button>
        )}
      </div>
      <div className="relative" style={{ height: failed ? "auto" : height }}>
        {src !== null ? (
          <>
            <HtmlRenderDocument
              key={generation}
              src={previewSrc(src, false)}
              onCite={props.onCite}
              onAskInSideChat={props.onAskInSideChat}
              title={title}
              threadRef={props.threadRef}
              className="block size-full"
              awaitingHeight={knownHeight === undefined}
              onContentHeight={(displayHeight, measured) => {
                // A held page asks for more than it gets, so its height would reopen it taller.
                const held = displayHeight < clampHtmlRenderFitHeight(measured.height);
                // Older published pages only send a height.
                rememberRenderHeight(
                  renderHeightKey(props.environmentId, attachmentId, measured.width ?? width),
                  held ? HTML_RENDER_MAX_FIT_HEIGHT : measured.height,
                );
                setContentHeight(displayHeight);
              }}
              onFullscreenChange={onFullscreenChange}
            />
            <div className="absolute end-2 top-2 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100">
              <SharedTooltipTrigger
                render={
                  <Button
                    aria-label={t("Open full screen")}
                    size="icon-xs-touch"
                    variant="glass"
                    onClick={async () => {
                      const url =
                        loaded !== null && loaded.expiresAt - Date.now() > MIN_URL_LIFE_MS
                          ? src
                          : await refresh().catch(() => null);
                      if (url !== null) {
                        setExpandedSrc(previewSrc(url, true));
                      } else
                        toastManager.add({
                          type: "error",
                          title: translateCurrent("Page unavailable"),
                          description: translateCurrent(
                            "Reconnect to the environment and try again.",
                          ),
                        });
                    }}
                  />
                }
                side="left"
                label={t("Open full screen")}
              >
                <Maximize2Icon className="size-3.5" />
              </SharedTooltipTrigger>
            </div>
            {expandedSrc !== null ? (
              <ExpandedHtmlRender
                environmentId={props.environmentId}
                resource={resource}
                src={expandedSrc}
                onCite={props.onCite}
                onAskInSideChat={props.onAskInSideChat}
                title={title}
                threadRef={props.threadRef}
                onClose={() => setExpandedSrc(null)}
              />
            ) : null}
          </>
        ) : failed ? (
          <div
            role="alert"
            className="flex size-full flex-col items-center justify-center gap-2 rounded-lg border border-border/40 bg-muted/40 p-4 text-center"
          >
            <p className="text-xs text-muted-foreground">
              {t("Unable to load {title}", { title })}
            </p>
            <div className="flex items-center gap-1">
              <Button
                disabled={busy}
                aria-label={t("Retry")}
                variant="outline"
                size="sm-touch"
                onClick={() => void recover(false)}
              >
                <RefreshCwIcon aria-hidden className="size-3.5" />
                {t("Retry")}
              </Button>
              <Button
                disabled={busy}
                aria-label={t("Download")}
                variant="outline"
                size="sm-touch"
                onClick={() => void recover(true)}
              >
                <DownloadIcon aria-hidden className="size-3.5" />
                {t("Download")}
              </Button>
            </div>
          </div>
        ) : (
          <p role="status" className="text-xs text-muted-foreground">
            {t("Loading...")}
          </p>
        )}
      </div>
    </div>
  );
}
