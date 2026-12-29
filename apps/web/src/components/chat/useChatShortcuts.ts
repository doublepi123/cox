import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { normalizeThreadSearchQuery } from "@t3tools/shared/String";
import { useEffect, useEffectEvent, useRef } from "react";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { composerKeyShortcutContexts } from "../../composer-logic";
import {
  findStepFromShortcut,
  isUseSelectionForFindShortcut,
  resolveChatShortcutCommand,
  resolveShortcutCommand,
  type ShortcutMatchContext,
} from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { isTerminalCloseConfirmPending } from "../../lib/terminalCloseConfirm";
import {
  preventRepeatedTerminalCloseShortcut,
  preventTerminalCloseShortcut,
} from "../../lib/terminalCloseShortcut";
import { getTerminalFocusOwner, type TerminalFocusOwner } from "../../lib/terminalFocus";
import { isRightPanelShortcutBlockedByContextMenu } from "../../shortcuts/rightPanelShortcuts";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { BranchToolbarHandle } from "../BranchToolbar";
import { setThreadFindSelection } from "./threadFindStore";
import { isInsideComposerFloatingLayer } from "./composerEventScope";
import {
  shouldTypeToFocusComposer,
  TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR,
} from "./composerFocusRedirect";
import { COMPOSER_SHORTCUT_COMMANDS, composerShortcutCommands } from "./composerShortcuts";

/** Returning false lets the key through, except for cycling while a terminal owns focus. */
export type ChatShortcutHandler = (context: {
  readonly event: KeyboardEvent;
  readonly terminalFocusOwner: TerminalFocusOwner | null;
}) => boolean | void;

export type ChatShortcutCommands = Partial<Record<KeybindingCommand, ChatShortcutHandler>>;

/** Window-level commands the main chat still runs while focus is in its side chat pane. */
const SIDE_CHAT_PANE_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "rightPanel.toggle",
  "rightPanel.close",
  "rightPanel.toggleMaximized",
]);
const SIDE_CHAT_OWN_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  "chat.find",
  "thread.toggleRead",
  "thread.steerQueuedMessage",
  "thread.editQueuedMessage",
  "thread.previousTurn",
  "thread.nextTurn",
]);
const OPEN_LAYER = `:is(${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR}):not([data-slot="sheet-popup"])`;
const PORTALLED_POPUP = `:is(${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR}):not([data-slot="sheet-popup"]):not([data-slot="sidebar"])`;
const ESCAPE_LAYER =
  ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot$="-popup"], [data-composer-stash-drawer="true"], [data-mcp-app-fullscreen]):not([data-workspace-right-panel]:not([data-open]))';
let popupOwner: Element | null = null;
const embeddedPanes = new Set<Element>();

function isInsidePortalledPopup(target: Element): boolean {
  return isInsideComposerFloatingLayer(target) || target.closest(PORTALLED_POPUP) !== null;
}

function trackPopupOwner(target: EventTarget | null) {
  if (!(target instanceof Element) || target.hasAttribute("data-base-ui-focus-guard")) return;
  const pane = target.closest("[data-side-chat-pane]");
  if (pane === null && isInsidePortalledPopup(target)) return;
  popupOwner = pane && embeddedPanes.has(pane) ? pane : null;
}

const onPopupOwnerEvent = (event: Event) => trackPopupOwner(event.target);

export function isSideChatShortcutTarget(target: EventTarget | null): boolean {
  return sideChatOwnerFor(target) !== null;
}

export function isSideChatCommandTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    (target.closest("[data-side-chat-pane]") !== null || isInsideComposerFloatingLayer(target))
  );
}

function sideChatOwnerFor(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  const pane = target.closest("[data-side-chat-pane]");
  if (pane) return pane;
  return popupOwner?.isConnected &&
    isInsidePortalledPopup(target) &&
    popupOwner.closest("[inert]") === null
    ? popupOwner
    : null;
}

function selectedThreadFindQuery(doc: Document, threadKey: string): string {
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return "";
  // Both ends must be in this chat's timeline, even when the window also shows a side chat.
  const node = selection.getRangeAt(0).commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const viewport = element?.closest<HTMLElement>("[data-thread-find-key]");
  if (viewport?.dataset.threadFindKey !== threadKey || isEditableFocused(element)) return "";
  return normalizeThreadSearchQuery(selection.toString().replace(/[\r\n]+/g, " "));
}

interface ChatShortcutsInput {
  readonly enabled: boolean;
  /**
   * A side chat inside another chat handles its pane's find and queue, composer chords, and its
   * portalled composer popups, while leaving other window shortcuts to the outer chat.
   */
  readonly embedded?: boolean;
  readonly composerElement?: HTMLElement | null;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly scriptKeybindings: ResolvedKeybindingsConfig;
  readonly getShortcutContext: (target: EventTarget | null) => ShortcutMatchContext & {
    readonly modelPickerOpen: boolean;
  };
  readonly threadFindActive: boolean;
  readonly threadFindKey?: string | null;
  /** Takes type-to-focus keys and the composer and branch toolbar chords. */
  readonly composerRef: ComposerHandleRef;
  readonly branchToolbarRef: { readonly current: BranchToolbarHandle | null };
  readonly closeThreadFind: () => void;
  readonly commands: ChatShortcutCommands;
  /** Handles commands not in `commands`, such as project scripts. */
  readonly fallback: (command: KeybindingCommand) => ChatShortcutHandler | undefined;
}

/**
 * The chat's window keyboard shortcuts, plus Escape closing thread find.
 * Listeners attach once; the effect events read the latest input, so handlers
 * act on the current render without re-registering on every change.
 */
export function useChatShortcuts(input: ChatShortcutsInput) {
  const embedded = input.embedded === true;
  const composerElement = embedded ? (input.composerElement ?? null) : null;
  // Resolve the binding during capture, but let inner Escape handlers dismiss first.
  const pendingStops = useRef(new WeakSet<KeyboardEvent>());
  const deferEscapeStop = (event: KeyboardEvent, owner: Document) => {
    if (event.key !== "Escape") return false;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      owner.querySelector(ESCAPE_LAYER) ||
      input.getShortcutContext(event.target).modelPickerOpen
    )
      return true;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
    pendingStops.current.add(event);
    return true;
  };
  const findStepRef = useRef<((delta: 1 | -1) => void) | null>(null);
  const handleFindShortcut = (event: KeyboardEvent) => {
    if (!event.metaKey && !event.ctrlKey) return false;
    const step = input.threadFindActive ? findStepFromShortcut(event) : null;
    if (step === null && !isUseSelectionForFindShortcut(event)) return false;

    const target = event.target instanceof Element ? event.target : null;
    const doc = document;
    const context = input.getShortcutContext(event.target);
    const inBar = target?.closest("[data-thread-find-bar]");
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      context.terminalFocus ||
      context.previewFocus ||
      context.modelPickerOpen ||
      doc.querySelector(OPEN_LAYER) ||
      (!inBar && target?.closest('[role="search"], [role="searchbox"], input[type="search"]')) ||
      (context.editableFocus && (step === null || (!inBar && !context.composerFocus)))
    ) {
      // Only step shortcuts must bypass the branch picker. Cmd+E can have a custom binding.
      return step !== null;
    }

    if (step !== null) {
      findStepRef.current?.(step);
    } else {
      if (!input.threadFindKey) return false;
      // Unfiltered, so commands handled by other listeners also keep the key.
      const boundCommand = resolveChatShortcutCommand(
        event,
        input.keybindings,
        input.scriptKeybindings,
        { context },
      );
      if (boundCommand !== null) return false;
      const query = selectedThreadFindQuery(doc, input.threadFindKey);
      if (!query) return false;
      setThreadFindSelection(input.threadFindKey, query);
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.target instanceof Element && event.target.closest("[data-keybinding-capture]")) {
      return;
    }
    const { keybindings } = input;
    if (preventRepeatedTerminalCloseShortcut(event, keybindings)) {
      event.stopPropagation();
      return;
    }
    if (input.threadFindActive && event.key === "Escape") return;
    if (isTerminalCloseConfirmPending() && preventTerminalCloseShortcut(event, keybindings)) {
      event.stopPropagation();
      return;
    }
    if (!input.enabled || isCommandPaletteOpen()) return;
    const inSideChatPane = sideChatOwnerFor(event.target) !== null;
    if (!inSideChatPane && handleFindShortcut(event)) return;
    const terminalFocusOwner = getTerminalFocusOwner();
    if (event.defaultPrevented && terminalFocusOwner === null) return;
    const getShortcutContext = () => {
      const cached = composerKeyShortcutContexts.get(event);
      if (cached) return cached;
      const context = {
        ...input.getShortcutContext(event.target),
        rightPanelOpen: input.composerRef.current?.isRightPanelOpen?.() ?? false,
      };
      composerKeyShortcutContexts.set(event, context);
      return context;
    };

    if (!inSideChatPane && shouldTypeToFocusComposer(event)) {
      const shortcutContext = getShortcutContext();
      const claimsCiteSelection =
        (event.view?.document ?? document).querySelector(
          '[data-assistant-cite-action="enabled"]',
        ) !== null &&
        resolveShortcutCommand(event, keybindings, { context: shortcutContext }) ===
          "chat.citeSelection";
      if (
        !claimsCiteSelection &&
        !shortcutContext.terminalFocus &&
        !shortcutContext.previewFocus &&
        !shortcutContext.modelPickerOpen &&
        input.composerRef.current?.insertTextAtEnd(event.key) === true
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    const command = resolveChatShortcutCommand(event, keybindings, input.scriptKeybindings, {
      ...(input.scriptKeybindings.length === 0
        ? {
            matchCommand: (candidate) =>
              inSideChatPane
                ? SIDE_CHAT_PANE_COMMANDS.has(candidate)
                : input.commands[candidate] !== undefined ||
                  COMPOSER_SHORTCUT_COMMANDS.has(candidate) ||
                  input.fallback(candidate) !== undefined,
          }
        : {}),
      readContext: getShortcutContext,
    });
    if (!command || (inSideChatPane && !SIDE_CHAT_PANE_COMMANDS.has(command))) return;
    if (isRightPanelShortcutBlockedByContextMenu(command)) return;
    const isBlockedByOpenLayer =
      command === "rightPanel.close" ||
      command === "rightPanel.toggle" ||
      command === "rightPanel.toggleMaximized" ||
      command === "terminal.toggle" ||
      command === "diff.toggle" ||
      command === "threadPanel.toggle";
    const isBlockingLayer = (layer: Element) => {
      if (
        layer.closest('[data-slot="sheet-popup"]') !== null ||
        layer.closest("[data-workspace-right-panel]") !== null
      ) {
        return false;
      }
      return !(
        command === "threadPanel.toggle" &&
        layer.matches('[data-slot="popover-popup"][data-workspace-area="details"]')
      );
    };
    const hasBlockingLayer =
      [...document.querySelectorAll(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)].some(isBlockingLayer) ||
      [...document.querySelectorAll('[role="dialog"]')].some(isBlockingLayer);
    if (
      command === "rightPanel.toggleMaximized" &&
      document.querySelector("[data-workspace-right-panel]") !== null
    ) {
      return;
    }
    if (isBlockedByOpenLayer && hasBlockingLayer) return;
    if (command === "thread.stop" && deferEscapeStop(event, document)) return;
    const run =
      input.commands[command] ??
      composerShortcutCommands(input.composerRef, input.branchToolbarRef)[command] ??
      input.fallback(command);
    if (!run) return;
    if (!inSideChatPane) popupOwner = null;
    const handled = run({ event, terminalFocusOwner });
    if (
      handled === false &&
      (terminalFocusOwner === null ||
        (command !== "terminal.previous" && command !== "terminal.next"))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
  });
  const handleEscape = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      (!embedded && !input.enabled) ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen() ||
      (sideChatOwnerFor(event.target) !== null) !== embedded
    )
      return;
    if (!input.threadFindActive) {
      if (!pendingStops.current.delete(event) || document.querySelector(ESCAPE_LAYER)) return;
      const run = input.commands["thread.stop"];
      if (!run || run({ event, terminalFocusOwner: getTerminalFocusOwner() }) === false) return;
      popupOwner = null;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const context = input.getShortcutContext(event.target);
    if (context.terminalFocus || context.previewFocus || context.modelPickerOpen) return;
    event.preventDefault();
    event.stopPropagation();
    input.closeThreadFind();
  });
  const handleSideChatShortcut = useEffectEvent((event: KeyboardEvent, pane: HTMLElement) => {
    if (event.defaultPrevented || isCommandPaletteOpen()) return;
    if (sideChatOwnerFor(event.target) !== pane || !isSideChatCommandTarget(event.target)) return;
    if (handleFindShortcut(event)) return;
    const readContext = () => {
      const cached = composerKeyShortcutContexts.get(event);
      if (cached) return cached;
      const context = {
        ...input.getShortcutContext(event.target),
        rightPanelOpen: input.composerRef.current?.isRightPanelOpen?.() ?? false,
      };
      composerKeyShortcutContexts.set(event, context);
      return context;
    };
    const command = resolveChatShortcutCommand(event, input.keybindings, input.scriptKeybindings, {
      matchCommand: (candidate) =>
        SIDE_CHAT_OWN_COMMANDS.has(candidate) || COMPOSER_SHORTCUT_COMMANDS.has(candidate),
      readContext,
    });
    let run: ChatShortcutHandler | undefined;
    if (command && SIDE_CHAT_OWN_COMMANDS.has(command)) run = input.commands[command];
    else if (
      command &&
      (isInsideComposerFloatingLayer(event.target) ||
        (event.target instanceof Node && composerElement?.contains(event.target)))
    ) {
      run = composerShortcutCommands(input.composerRef, input.branchToolbarRef)[command];
    }
    if (!run || run({ event, terminalFocusOwner: null }) === false) return;
    event.preventDefault();
    event.stopPropagation();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches window capture shortcut and popup-owner listeners with pane/window find dismissal
  useEffect(() => {
    const pane = embedded
      ? (composerElement?.closest<HTMLElement>("[data-side-chat-pane]") ?? null)
      : null;
    const target: Pick<HTMLElement, "addEventListener" | "removeEventListener"> | null = embedded
      ? pane
      : window;
    if (!target) return;
    if (pane) {
      if (embeddedPanes.size === 0) {
        window.addEventListener("focusin", onPopupOwnerEvent, true);
        window.addEventListener("pointerdown", onPopupOwnerEvent, true);
      }
      embeddedPanes.add(pane);
      trackPopupOwner(document.activeElement);
    }
    const onKeyDownCapture = (event: KeyboardEvent) =>
      pane ? handleSideChatShortcut(event, pane) : handleShortcut(event);
    const onKeyDown = (event: KeyboardEvent) => handleEscape(event);
    window.addEventListener("keydown", onKeyDownCapture, true);
    target.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDownCapture, true);
      target.removeEventListener("keydown", onKeyDown);
      if (pane) {
        embeddedPanes.delete(pane);
        if (popupOwner === pane) popupOwner = null;
        if (embeddedPanes.size === 0) {
          window.removeEventListener("focusin", onPopupOwnerEvent, true);
          window.removeEventListener("pointerdown", onPopupOwnerEvent, true);
        }
      }
    };
  }, [composerElement, embedded]);
  return findStepRef;
}
