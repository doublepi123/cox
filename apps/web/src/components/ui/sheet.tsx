import { useTranslation } from "../../i18n";
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { ControlledOpenContext, renderRetainedPopup } from "~/components/ui/dialog";

function Sheet<Payload>(props: SheetPrimitive.Root.Props<Payload>) {
  return (
    <ControlledOpenContext value={props.open}>
      <SheetPrimitive.Root {...props} />
    </ControlledOpenContext>
  );
}

const SheetPortal = SheetPrimitive.Portal;

type SheetLayer = "default" | "raised";

function SheetBackdrop({
  className,
  instant = false,
  layer,
  ...props
}: SheetPrimitive.Backdrop.Props & {
  instant?: boolean;
  layer?: SheetLayer;
}) {
  return (
    <SheetPrimitive.Backdrop
      className={cn(
        "fixed inset-0 bg-background/60 backdrop-blur-xs transition-all duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0",
        layer === "raised" ? "z-50" : "z-(--z-sheet)",
        instant &&
          "transition-none! data-ending-style:opacity-100! data-starting-style:opacity-100!",
        className,
      )}
      data-slot="sheet-backdrop"
      {...props}
    />
  );
}

function SheetViewport({
  className,
  layer,
  side,
  variant = "default",
  ...props
}: SheetPrimitive.Viewport.Props & {
  layer?: SheetLayer;
  side?: "right" | "left" | "top" | "bottom";
  variant?: "default" | "inset" | "sidebar" | "right-panel";
}) {
  return (
    <SheetPrimitive.Viewport
      className={cn(
        "fixed inset-0 grid [-webkit-app-region:no-drag]",
        layer === "raised" ? "z-50" : "z-(--z-sheet)",
        side === "bottom" && "grid grid-rows-[1fr_auto] pt-[max(3rem,var(--workspace-safe-top))]",
        side === "top" && "grid grid-rows-[auto_1fr] pb-[max(3rem,var(--workspace-safe-bottom))]",
        side === "left" && "flex justify-start",
        side === "right" && "flex justify-end",
        variant === "inset" && "sm:p-4",
        className,
      )}
      data-slot="sheet-viewport"
      {...props}
    />
  );
}

function SheetPopup({
  className,
  children,
  showCloseButton = true,
  keepMounted = false,
  transitionDurationMs,
  side = "right",
  variant = "default",
  width = "default",
  style,
  ...props
}: SheetPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  keepMounted?: boolean;
  transitionDurationMs?: number;
  side?: "right" | "left" | "top" | "bottom";
  variant?: "default" | "inset" | "sidebar" | "right-panel";
  width?: "default" | "wide";
}) {
  const { t } = useTranslation();
  const transitionStyle =
    transitionDurationMs === undefined
      ? undefined
      : ({ transitionDuration: `${transitionDurationMs}ms` } satisfies CSSProperties);
  const instant = transitionDurationMs === 0;
  const layer = variant === "right-panel" && width === "wide" ? "raised" : "default";

  return (
    <SheetPortal keepMounted={keepMounted}>
      <SheetBackdrop instant={instant} layer={layer} style={transitionStyle} />
      <SheetViewport layer={layer} side={side} variant={variant}>
        <SheetPrimitive.Popup
          className={cn(
            "relative flex max-h-full min-h-0 w-full min-w-0 flex-col bg-popover not-dark:bg-clip-padding text-popover-foreground shadow-lg/5 transition-[opacity,translate] duration-200 ease-in-out will-change-transform before:pointer-events-none before:absolute before:inset-0 before:shadow-[0_1px_--theme(--color-black/4%)] data-ending-style:opacity-0 data-starting-style:opacity-0 max-sm:before:hidden dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
            side === "bottom" &&
              "row-start-2 border-t pb-safe pl-safe pr-safe data-ending-style:translate-y-8 data-starting-style:translate-y-8",
            side === "top" &&
              "border-b pt-safe pl-safe pr-safe data-ending-style:-translate-y-8 data-starting-style:-translate-y-8",
            side === "left" &&
              "w-[calc(100%-(--spacing(12)))] max-w-md border-e data-ending-style:-translate-x-8 data-starting-style:-translate-x-8",
            side === "right" &&
              "col-start-2 w-[calc(100%-(--spacing(12)))] max-w-md border-s data-ending-style:translate-x-8 data-starting-style:translate-x-8",
            (side === "left" || side === "right") &&
              variant !== "sidebar" &&
              "max-sm:pt-safe max-sm:pb-safe",
            variant === "inset" &&
              "before:hidden sm:rounded-2xl sm:border sm:before:rounded-[calc(var(--radius-2xl)-1px)] sm:**:data-[slot=sheet-footer]:rounded-b-[calc(var(--radius-2xl)-1px)]",
            variant === "sidebar" &&
              "h-full max-h-full w-(--sidebar-width) max-w-none bg-sidebar surface-grain p-0 text-sidebar-foreground",
            variant === "right-panel" &&
              "max-[768px]:w-full max-[768px]:max-w-none max-[768px]:min-w-0 max-[768px]:border-s-0 max-[768px]:pt-safe max-[768px]:pr-safe max-[768px]:pb-safe wco:mt-(--workspace-topbar-height) wco:h-[calc(100%-var(--workspace-topbar-height))] wco:max-h-[calc(100%-var(--workspace-topbar-height))]",
            variant === "right-panel" &&
              width === "default" &&
              "w-[min(42vw,28rem)] min-w-80 max-w-[28rem]",
            width === "wide" && "w-[min(92vw,64rem)] max-w-none max-[768px]:pl-safe",
            instant &&
              "transition-none! will-change-auto! data-ending-style:translate-x-0! data-starting-style:translate-x-0! data-ending-style:translate-y-0! data-starting-style:translate-y-0! data-ending-style:opacity-100! data-starting-style:opacity-100!",
            className,
          )}
          data-slot="sheet-popup"
          render={keepMounted ? undefined : renderRetainedPopup}
          style={{ ...transitionStyle, ...style }}
          {...props}
        >
          {children}
          {showCloseButton && (
            <div
              className={cn(
                "absolute end-2 top-2",
                (side === "left" || side === "right") &&
                  variant !== "sidebar" &&
                  "max-sm:top-[max(0.5rem,var(--workspace-safe-top))] max-sm:end-[max(0.5rem,var(--workspace-safe-right))]",
              )}
            >
              <SheetPrimitive.Close
                aria-label={t("Close")}
                render={<Button size="icon" variant="ghost" />}
              >
                <XIcon />
              </SheetPrimitive.Close>
            </div>
          )}
        </SheetPrimitive.Popup>
      </SheetViewport>
    </SheetPortal>
  );
}

function SheetHeader({
  className,
  visuallyHidden = false,
  ...props
}: React.ComponentProps<"div"> & {
  visuallyHidden?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 p-6 in-[[data-slot=sheet-popup]:has([data-slot=sheet-panel])]:pb-3 max-sm:pb-4",
        visuallyHidden && "sr-only",
        className,
      )}
      data-slot="sheet-header"
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      className={cn("font-semibold text-xl leading-snug", className)}
      data-slot="sheet-title"
      {...props}
    />
  );
}

function SheetDescription({ className, ...props }: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      className={cn("text-muted-foreground text-sm", className)}
      data-slot="sheet-description"
      {...props}
    />
  );
}

export {
  Sheet,
  SheetPortal,
  SheetBackdrop,
  SheetBackdrop as SheetOverlay,
  SheetPopup,
  SheetPopup as SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
};
