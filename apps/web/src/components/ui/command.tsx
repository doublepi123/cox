import { Dialog as CommandDialogPrimitive } from "@base-ui/react/dialog";
import { SearchIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { closeOpenPopups } from "./open-popups";
import type * as React from "react";
import { cn } from "~/lib/utils";
import { useNativeTitlebarHeight } from "~/lib/windowControlsOverlay";
import {
  Autocomplete,
  AutocompleteCollection,
  AutocompleteGroup,
  AutocompleteGroupLabel,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompleteListHeading,
  AutocompleteListVirtualized,
} from "~/components/ui/autocomplete";
import { DIALOG_BACKDROP_CLASS, DIALOG_POPUP_CLASS } from "~/components/ui/dialog-styles";
import { Button } from "~/components/ui/button";
import { Kbd, KbdGroup } from "./kbd";
import { useMediaQuery } from "~/hooks/useMediaQuery";

const CommandDialog = CommandDialogPrimitive.Root;

const CommandDialogPortal = CommandDialogPrimitive.Portal;

function CommandDialogTrigger(props: CommandDialogPrimitive.Trigger.Props) {
  return <CommandDialogPrimitive.Trigger data-slot="command-dialog-trigger" {...props} />;
}

function CommandDialogBackdrop({ className, ...props }: CommandDialogPrimitive.Backdrop.Props) {
  return (
    <CommandDialogPrimitive.Backdrop
      className={cn(DIALOG_BACKDROP_CLASS, className)}
      data-slot="command-dialog-backdrop"
      {...props}
    />
  );
}

function CommandDialogViewport({ className, ...props }: CommandDialogPrimitive.Viewport.Props) {
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  const titlebarStyle = {
    "--command-titlebar-height": `${nativeTitlebarHeight}px`,
  } as React.CSSProperties;
  return (
    <CommandDialogPrimitive.Viewport
      className={cn(
        "pointer-events-none fixed inset-0 z-50 flex flex-col items-center [-webkit-app-region:no-drag] px-[max(1rem,var(--workspace-safe-left),var(--workspace-safe-right))] pt-[max(--spacing(4),4vh,var(--workspace-safe-top),calc(var(--command-titlebar-height)+--spacing(2)))] pb-[max(--spacing(4),4vh,var(--workspace-safe-bottom))] sm:pt-[max(min(25vh,calc(90vh-26.25rem)),10vh,var(--workspace-safe-top),calc(var(--command-titlebar-height)+--spacing(2)))] sm:pb-[max(10vh,var(--workspace-safe-bottom))]",
        className,
      )}
      data-slot="command-dialog-viewport"
      style={titlebarStyle}
      {...props}
    />
  );
}

const POPUP =
  '[data-open]:is([data-slot="menu-popup"],[data-slot="select-popup"],[data-slot="popover-popup"],[data-slot="combobox-popup"])';
const canFocus = (el: HTMLElement | null): el is HTMLElement =>
  !!(el && el !== document.body && !el.closest(":disabled,[inert]")) &&
  el.checkVisibility({ visibilityProperty: true });
// Rendered inside the portal, so it mounts each time the palette opens.
function CloseOpenPopups({ triggerRef }: { triggerRef: React.RefObject<HTMLElement | null> }) {
  useLayoutEffect(() => {
    const byId = (el: Element) => document.getElementById(el.getAttribute("aria-controls") ?? "");
    const open = [...document.querySelectorAll<HTMLElement>("[data-popup-open][aria-controls]")];
    triggerRef.current = open.find((el) => !el.closest(POPUP) && byId(el)?.closest(POPUP)) ?? null;
  }, [triggerRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- popups opened before the palette would stay drawn above it
  useEffect(closeOpenPopups, []);
  return null;
}

function CommandDialogPopup({
  className,
  children,
  finalFocus,
  onBackdropPointerDown,
  panel = "default",
  ...props
}: CommandDialogPrimitive.Popup.Props & {
  onBackdropPointerDown?: React.PointerEventHandler<HTMLDivElement>;
  panel?: "default" | "palette" | "clipped";
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const coarsePointer = useMediaQuery({ pointer: "coarse" });
  const triggerRef = useRef<HTMLElement | null>(null);
  const resolveFinalFocus: CommandDialogPrimitive.Popup.Props["finalFocus"] = (closeType) => {
    const next = typeof finalFocus === "function" ? finalFocus(closeType) : (finalFocus ?? true);
    if (next === false || next === undefined) return false;
    const active = document.activeElement;
    if (
      next === true &&
      typeof finalFocus !== "function" &&
      active &&
      active !== document.body &&
      !popupRef.current?.contains(active)
    )
      return false;
    const target = next === true || next === null ? null : "current" in next ? next.current : next;
    if (canFocus(target)) return target;
    const trigger = triggerRef.current;
    return canFocus(trigger) ? trigger : (target ?? true);
  };
  return (
    <CommandDialogPortal>
      <CloseOpenPopups triggerRef={triggerRef} />
      <CommandDialogBackdrop onPointerDown={onBackdropPointerDown} />
      <CommandDialogViewport>
        <CommandDialogPrimitive.Popup
          // The first tabbable can be an input addon, such as a submenu's Back button.
          initialFocus={() => {
            const popup = popupRef.current;
            if (coarsePointer) return popup;
            return (
              popup?.querySelector<HTMLInputElement>(
                'input:not(:disabled):not([aria-hidden="true"])',
              ) ?? popup
            );
          }}
          finalFocus={resolveFinalFocus}
          ref={popupRef}
          className={cn(
            DIALOG_POPUP_CLASS,
            "pointer-events-auto max-h-105 max-w-xl text-foreground",
            panel === "palette" && "h-105 overflow-hidden",
            panel === "clipped" && "overflow-hidden",
            className,
          )}
          data-slot="command-dialog-popup"
          {...props}
        >
          {children}
        </CommandDialogPrimitive.Popup>
      </CommandDialogViewport>
    </CommandDialogPortal>
  );
}

function CommandOverlayPopup({ className, ...props }: React.ComponentProps<"div">) {
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  const style = {
    "--command-titlebar-height": String(nativeTitlebarHeight) + "px",
  } as React.CSSProperties;
  return (
    <div
      className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center px-[max(1rem,var(--workspace-safe-left),var(--workspace-safe-right))] pt-[max(--spacing(4),4vh,var(--workspace-safe-top),calc(var(--command-titlebar-height)+--spacing(2)))] pb-[max(--spacing(4),4vh,var(--workspace-safe-bottom))] sm:pt-[max(min(25vh,calc(90vh-26.25rem)),10vh,var(--workspace-safe-top),calc(var(--command-titlebar-height)+--spacing(2)))] sm:pb-[max(10vh,var(--workspace-safe-bottom))]"
      style={style}
    >
      <div
        className={cn(
          DIALOG_POPUP_CLASS,
          "pointer-events-auto max-h-105 max-w-xl overflow-hidden text-foreground",
          className,
        )}
        data-slot="command-overlay-popup"
        {...props}
      />
    </div>
  );
}
function Command({
  autoHighlight = "always",
  keepHighlight = true,
  ...props
}: React.ComponentProps<typeof Autocomplete>) {
  return (
    <Autocomplete
      autoHighlight={autoHighlight}
      inline
      keepHighlight={keepHighlight}
      open
      {...props}
    />
  );
}

function CommandInput({
  className,
  placeholder,
  ...props
}: React.ComponentProps<typeof AutocompleteInput>) {
  const coarsePointer = useMediaQuery({ pointer: "coarse" });
  return (
    <div className="px-[var(--command-shell-inset)] py-1.5 [&_[data-slot=autocomplete-start-addon]]:ps-[calc(var(--command-shell-inset)+0.0625rem)]">
      <AutocompleteInput
        autoFocus={!coarsePointer}
        variant="command"
        className={className}
        placeholder={placeholder}
        size="lg"
        startAddon={<SearchIcon className="translate-x-0.5 text-icon-muted" />}
        {...props}
      />
    </div>
  );
}

function CommandList({ className, ...props }: React.ComponentProps<typeof AutocompleteList>) {
  return (
    <AutocompleteList spacing="command" className={className} data-slot="command-list" {...props} />
  );
}

function CommandListVirtualized({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteListVirtualized>) {
  return (
    <AutocompleteListVirtualized column className={className} data-slot="command-list" {...props} />
  );
}

function CommandListHeading({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteListHeading>) {
  return (
    <AutocompleteListHeading className={className} data-slot="command-group-label" {...props} />
  );
}

function CommandPanel({
  className,
  sizing,
  ...props
}: React.ComponentProps<"div"> & { sizing?: "fill" | "tall-list" | "default" }) {
  return (
    <div
      className={cn(
        "relative min-h-0 overflow-hidden rounded-t-xl not-has-[+[data-slot=command-footer]]:rounded-b-2xl bg-transparent **:data-[slot=scroll-area-scrollbar]:mt-2 [touch-action:pan-y]",
        sizing === "fill" && "flex min-h-0 flex-1 flex-col",
        sizing === "tall-list" && "max-h-[min(34rem,76vh)]",
        sizing === "default" && "flex max-h-[min(28rem,70vh)] min-h-0 flex-col",
        className,
      )}
      {...props}
    />
  );
}

function CommandGroup({ className, ...props }: React.ComponentProps<typeof AutocompleteGroup>) {
  return <AutocompleteGroup className={className} data-slot="command-group" {...props} />;
}

function CommandGroupLabel({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteGroupLabel>) {
  return (
    <AutocompleteGroupLabel className={className} data-slot="command-group-label" {...props} />
  );
}

function CommandCollection({ ...props }: React.ComponentProps<typeof AutocompleteCollection>) {
  return <AutocompleteCollection data-slot="command-collection" {...props} />;
}

// Pass active to override primitive hover/keyboard highlights when the palette tracks its own row.
function CommandItem({
  className,
  active,
  ...props
}: React.ComponentProps<typeof AutocompleteItem> & { active?: boolean }) {
  return (
    <AutocompleteItem
      variant="command"
      {...(active === undefined ? {} : { active })}
      className={className}
      data-active={active || undefined}
      data-slot="command-item"
      {...props}
    />
  );
}

function CommandShortcut({ className, children, ...props }: React.ComponentProps<"kbd">) {
  const keys = typeof children === "string" ? children.split(/\+(?!$)|(?<=[⌃⌥⇧⌘])/) : null;
  return (
    <span className="ms-auto inline-flex">
      <KbdGroup className={className} data-slot="command-shortcut" {...props}>
        {keys
          ? keys.map((key, index) => <Kbd key={index === keys.length - 1 ? "key" : key}>{key}</Kbd>)
          : children}
      </KbdGroup>
    </span>
  );
}

function CommandFooter({
  className,
  mobileStack = false,
  ...props
}: React.ComponentProps<"div"> & { mobileStack?: boolean }) {
  return (
    <div
      className={cn(
        "relative flex items-center justify-between gap-2 rounded-b-[calc(var(--radius-2xl)-1px)] border-t border-foreground/[0.07] bg-foreground/[0.025] px-[var(--command-content-inset)] py-2.5 font-medium text-sm text-muted-foreground [&_[data-slot=kbd-group]]:font-sans [&_[data-slot=kbd]]:bg-foreground/[0.08] [&_[data-slot=kbd]]:text-foreground [&_[data-slot=kbd]]:ring-0",
        mobileStack && "max-sm:flex-col max-sm:items-start",
        className,
      )}
      data-slot="command-footer"
      {...props}
    />
  );
}

function CommandFooterAction({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "variant">) {
  return <Button {...props} variant="command-hint" size="command-hint" className={className} />;
}

export {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandDialogTrigger,
  CommandOverlayPopup,
  CommandFooter,
  CommandFooterAction,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandListHeading,
  CommandListVirtualized,
  CommandPanel,
  CommandShortcut,
};
