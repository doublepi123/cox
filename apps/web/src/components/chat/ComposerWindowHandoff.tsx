import type { DesktopComputerBridge } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { composerFloatingLayerProps } from "./composerEventScope";

type Handoff = Required<
  Pick<DesktopComputerBridge, "listComputerHandoffWindows" | "previewComputerHandoffWindow">
>;
type Preview = Awaited<ReturnType<Handoff["previewComputerHandoffWindow"]>>;
type Point = { x: number; y: number };
type Region = { start: Point; end: Point };

async function screenshotFile(image: HTMLImageElement, preview: Preview, region: Region | null) {
  const { width, height } = preview;
  const bounds = region
    ? {
        x: Math.floor(Math.min(region.start.x, region.end.x) * width),
        y: Math.floor(Math.min(region.start.y, region.end.y) * height),
        right: Math.ceil(Math.max(region.start.x, region.end.x) * width),
        bottom: Math.ceil(Math.max(region.start.y, region.end.y) * height),
      }
    : { x: 0, y: 0, right: width, bottom: height };
  const canvas = document.createElement("canvas");
  canvas.width = bounds.right - bounds.x;
  canvas.height = bounds.bottom - bounds.y;
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.width < 1 || canvas.height < 1) throw new Error("Choose a larger region.");
  ctx.drawImage(
    image,
    bounds.x,
    bounds.y,
    canvas.width,
    canvas.height,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not attach this screenshot.");
  return new File([blob], region ? "window-region.png" : "window-screenshot.png", {
    type: "image/png",
  });
}

export function ComposerWindowHandoff({
  bridge,
  onClose,
  onAttach,
}: {
  bridge: Handoff;
  onClose: () => void;
  onAttach: (file: File) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [sources, setSources] = useState<Awaited<
    ReturnType<Handoff["listComputerHandoffWindows"]>
  > | null>(null);
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [region, setRegion] = useState<Region | null>(null);
  const [mode, setMode] = useState<"window" | "region">("window");
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const image = useRef<HTMLImageElement>(null);
  const current = useRef(0);
  const dragging = useRef<Point | null>(null);
  const listWindows = bridge.listComputerHandoffWindows;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists native capture targets only while the user-opened picker is mounted
  useEffect(() => {
    const token = ++current.current;
    void listWindows().then(
      (windows) => {
        if (current.current === token) setSources(windows);
      },
      (failure: unknown) => {
        if (current.current === token) setError(String(failure));
      },
    );
    return () => {
      current.current++;
    };
  }, [listWindows]);
  const close = () => {
    current.current++;
    onClose();
  };
  const clearPreview = () => {
    current.current++;
    setPreview(null);
    setLoaded(false);
    setRegion(null);
    setLoading(false);
    setError(null);
  };
  const updatePreview = async () => {
    clearPreview();
    const token = current.current;
    setLoading(true);
    try {
      const next = await bridge.previewComputerHandoffWindow(source);
      if (current.current !== token) return;
      if (!next.dataUrl.startsWith("data:image/png;base64,"))
        throw new Error("Invalid screenshot.");
      setPreview(next);
    } catch (failure) {
      if (current.current === token) setError(String(failure));
    } finally {
      if (current.current === token) setLoading(false);
    }
  };
  const attach = async () => {
    if (!image.current || !preview) return;
    const token = current.current;
    setLoading(true);
    try {
      const file = await screenshotFile(image.current, preview, mode === "region" ? region : null);
      if (current.current !== token) return;
      const attached = await onAttach(file);
      if (current.current !== token) return;
      if (attached) close();
      else setError(t("Could not attach this screenshot."));
    } catch (failure) {
      if (current.current === token) setError(String(failure));
    } finally {
      if (current.current === token) setLoading(false);
    }
  };
  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    return {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    };
  };
  const validRegion =
    !!region &&
    Math.abs(region.end.x - region.start.x) > 0.005 &&
    Math.abs(region.end.y - region.start.y) > 0.005;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup width="2xl" {...composerFloatingLayerProps}>
        <DialogTitle>{t("Attach a window screenshot")}</DialogTitle>
        <p className="text-sm text-muted-foreground">
          {t(
            "Preview stays on this device until you attach it. The screenshot is not sent as a message automatically.",
          )}
        </p>
        <label className="flex flex-col gap-1 text-sm">
          {t("Window")}
          <select
            className="rounded-md border bg-background p-2"
            value={source}
            onChange={(event) => {
              clearPreview();
              setSource(event.target.value);
            }}
          >
            <option value="">
              {sources === null && !error ? t("Loading windows…") : t("Choose a window")}
            </option>
            {(sources ?? []).map(({ id, title }) => (
              <option key={id} value={id}>
                {title || t("Untitled window")}
              </option>
            ))}
          </select>
        </label>
        {sources?.length === 0 ? <p>{t("No windows are available for capture.")}</p> : null}
        <Button type="button" disabled={!source || loading} onClick={updatePreview}>
          {t("Preview selected window")}
        </Button>
        {preview ? (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={mode === "region"}
                onChange={(event) => setMode(event.target.checked ? "region" : "window")}
              />
              {t("Attach only a selected region")}
            </label>
            {mode === "region" ? (
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm">{t("Drag a box around the part to attach.")}</p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    setRegion({ start: { x: 0.25, y: 0.25 }, end: { x: 0.75, y: 0.75 } })
                  }
                >
                  {t("Choose center region")}
                </Button>
              </div>
            ) : null}
            <div className="flex max-h-[45vh] justify-center overflow-auto">
              <div
                className={
                  mode === "region"
                    ? "relative w-fit touch-none cursor-crosshair select-none"
                    : "relative w-fit"
                }
                onPointerDown={(event) => {
                  if (mode !== "region" || event.button !== 0) return;
                  const start = point(event);
                  dragging.current = start;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setRegion({ start, end: start });
                }}
                onPointerMove={(event) => {
                  if (dragging.current) setRegion({ start: dragging.current, end: point(event) });
                }}
                onPointerUp={(event) => {
                  if (dragging.current) setRegion({ start: dragging.current, end: point(event) });
                  dragging.current = null;
                }}
                onPointerCancel={() => {
                  dragging.current = null;
                  setRegion(null);
                }}
              >
                <img
                  ref={image}
                  onLoad={() => setLoaded(true)}
                  className="block max-h-[44vh] max-w-full rounded border"
                  src={preview.dataUrl}
                  alt={t("Private window preview")}
                  draggable={false}
                />
                {mode === "region" && region ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute border-2 border-white bg-blue-500/20"
                    style={{
                      left: `${Math.min(region.start.x, region.end.x) * 100}%`,
                      top: `${Math.min(region.start.y, region.end.y) * 100}%`,
                      width: `${Math.abs(region.start.x - region.end.x) * 100}%`,
                      height: `${Math.abs(region.start.y - region.end.y) * 100}%`,
                    }}
                  />
                ) : null}
              </div>
            </div>
          </>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            {t("Cancel")}
          </Button>
          <Button
            type="button"
            disabled={!preview || !loaded || loading || (mode === "region" && !validRegion)}
            onClick={attach}
          >
            {t("Attach screenshot to draft")}
          </Button>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
