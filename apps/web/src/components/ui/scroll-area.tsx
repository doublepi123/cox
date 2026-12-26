import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";

import { cn } from "~/lib/utils";

function getVirtualizedScrollFadeClassName({ top, bottom }: { top: boolean; bottom: boolean }) {
  if (!top && !bottom) return undefined;

  return cn(
    "virtualized-scroll-fade [--fade-size:1.5rem]",
    top &&
      bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size),black_calc(100%-var(--fade-size)),transparent)]",
    top &&
      !bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size))]",
    !top &&
      bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,black_calc(100%-var(--fade-size)),transparent)]",
  );
}

function ScrollArea({
  className,
  children,
  scrollFade = false,
  scrollFadePadding = true,
  scrollbarGutter = false,
  hideScrollbars = false,
  chainVerticalScroll = false,
  observeContent = false,
  radius = "inherit",
  viewportTabIndex,
  sizing = "default",
  scrollbarInset = false,
  preset,
  ...props
}: ScrollAreaPrimitive.Root.Props & {
  /**
   * "horizontal" is for content that only overflows sideways and can be very tall: it uses one
   * gradient, because Chromium rasterizes the four-sided mask slowly at some subpixel heights.
   */
  scrollFade?: boolean | "horizontal";
  scrollFadePadding?: boolean;
  scrollbarGutter?: boolean;
  hideScrollbars?: boolean;
  chainVerticalScroll?: boolean;
  observeContent?: boolean;
  radius?: "inherit" | "none";
  viewportTabIndex?: number;
  sizing?: "default" | "content" | "flex" | "diagnostics";
  scrollbarInset?: boolean;
  preset?:
    | "onboarding"
    | "imports"
    | "banner-stash"
    | "banner-input"
    | "banner-activity"
    | "banner"
    | "checks"
    | "picker"
    | "composer-suggestions"
    | "picker-candidates"
    | "picker-threads"
    | "diagnostics"
    | "resources"
    | "processes"
    | undefined;
}) {
  return (
    <ScrollAreaPrimitive.Root
      className={cn(
        "relative size-full min-h-0 overflow-hidden",
        radius === "none" ? "rounded-none" : "rounded-[inherit]",
        sizing === "content" && "h-auto",
        sizing === "flex" && "min-w-0 flex-1",
        sizing === "diagnostics" && "w-full max-w-full",
        scrollbarInset && "*:data-[slot=scroll-area-scrollbar]:data-[orientation=vertical]:my-4",
        preset === "onboarding" && "mt-5 h-auto max-h-[min(32rem,55dvh)]",
        preset === "imports" && "mt-2 h-auto max-h-80",
        preset === "banner-stash" && "flex h-auto max-h-[min(24rem,40dvh)] flex-col",
        preset === "banner-input" &&
          "h-auto max-h-[min(24rem,40dvh)] max-sm:min-h-0 max-sm:max-h-[min(55dvh,calc(var(--visual-viewport-height,100dvh)-9rem))]",
        preset === "banner-activity" && "h-auto max-h-[min(var(--available-height),24rem,40dvh)]",
        preset === "banner" && "h-auto max-h-[min(24rem,40dvh)]",
        preset === "checks" && "-me-3 w-auto max-h-64",
        preset === "picker" && "max-h-64",
        preset === "composer-suggestions" && "flex max-h-72 flex-col",
        preset === "picker-candidates" && "max-h-72",
        preset === "picker-threads" && "flex max-h-80 flex-col",
        preset === "diagnostics" && "max-h-[min(64vh,44rem)] w-full max-w-full",
        preset === "resources" && "max-h-[min(68vh,48rem)] w-full max-w-full",
        preset === "processes" && "max-h-[28rem] w-full max-w-full",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        {...(viewportTabIndex === undefined ? {} : { tabIndex: viewportTabIndex })}
        className={cn(
          "h-full max-h-[inherit] overflow-auto overscroll-contain rounded-[inherit] outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background data-has-overflow-x:overscroll-x-contain",
          chainVerticalScroll && "overscroll-y-auto",
          scrollFade && "focus-visible:mask-none [--fade-size:1.5rem]",
          scrollFade === true &&
            "mask-t-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-y-start)))] mask-b-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-y-end)))] mask-l-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-start)))] mask-r-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-end)))]",
          scrollFade === "horizontal" &&
            "mask-[linear-gradient(to_right,transparent,black_min(var(--fade-size),var(--scroll-area-overflow-x-start)),black_calc(100%-min(var(--fade-size),var(--scroll-area-overflow-x-end))),transparent)] mask-no-repeat",
          scrollFade && scrollFadePadding && "scroll-p-[var(--fade-size)]",
          scrollFade && !scrollFadePadding && "has-focus-visible:mask-none",
          scrollbarGutter && "scrollbar-gutter-stable",
          hideScrollbars &&
            "[-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        )}
        data-slot="scroll-area-viewport"
      >
        {observeContent ? (
          // Base UI only observes content resizes through Content; minWidth overrides its fit-content default.
          <ScrollAreaPrimitive.Content style={{ minWidth: 0 }}>
            {children}
          </ScrollAreaPrimitive.Content>
        ) : (
          children
        )}
      </ScrollAreaPrimitive.Viewport>
      {!hideScrollbars && (
        <>
          <ScrollBar orientation="vertical" />
          <ScrollBar orientation="horizontal" />
          <ScrollAreaPrimitive.Corner data-slot="scroll-area-corner" />
        </>
      )}
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      className={cn(
        "flex opacity-0 transition-opacity delay-300 data-[orientation=horizontal]:mx-1 data-[orientation=horizontal]:mb-px data-[orientation=horizontal]:h-1.5 data-[orientation=vertical]:my-1 data-[orientation=vertical]:mr-px data-[orientation=vertical]:w-1.5 data-[orientation=horizontal]:flex-col data-hovering:opacity-100 data-scrolling:opacity-100 data-hovering:delay-0 data-scrolling:delay-0 data-hovering:duration-100 data-scrolling:duration-100",
        className,
      )}
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        className="relative flex-1 rounded-full bg-[var(--app-scrollbar-thumb)] transition-colors hover:bg-[var(--app-scrollbar-thumb-hover)]"
        data-slot="scroll-area-thumb"
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

export { getVirtualizedScrollFadeClassName, ScrollArea, ScrollBar };
