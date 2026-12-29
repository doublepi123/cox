import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { useEffect, useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@t3tools/shared/keybindings";
import { dismissContextMenu, showContextMenuFallback } from "~/contextMenuFallback";
import { isPreviewFocused } from "~/lib/previewFocus";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { render } from "../../../test/render";
import { RightPanelSheet } from "../RightPanelSheet";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup } from "../ui/popover";
import type { BranchToolbarHandle } from "../BranchToolbar";
import type { ChatComposerHandle } from "./ChatComposer";
import { ThreadFindBar } from "./ThreadFindBar";
import { closeThreadFind, useThreadFindStore } from "./threadFindStore";
import { useChatShortcuts } from "./useChatShortcuts";

const shortcutContext = {
  terminalFocus: false,
  terminalOpen: false,
  previewFocus: false,
  previewOpen: false,
  isWeb: true,
  isDesktop: false,
  modelPickerOpen: false,
};

const focusOnMount = (element: HTMLElement | null) => element?.focus();

const ctrl = (key: string, command: KeybindingCommand, shiftKey = false) => ({
  command,
  shortcut: { key, metaKey: false, ctrlKey: true, shiftKey, altKey: false, modKey: false },
});

// Stands in for the right panel's launcher, which needs the whole app around it. Like the
// real one it takes focus, advertises its letters in `data-surface-launcher-keys`, and
// claims one from its own window capture listener unless the key was already handled.
function Launcher(props: { keys: string; received: string[] }) {
  useEffect(() => {
    const claim = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const key = surfaceShortcutKey(event);
      if (key === null || !props.keys.toLowerCase().includes(key)) return;
      event.preventDefault();
      props.received.push(event.key);
    };
    window.addEventListener("keydown", claim, true);
    return () => window.removeEventListener("keydown", claim, true);
  }, [props.keys, props.received]);
  return (
    <div
      ref={focusOnMount}
      tabIndex={0}
      aria-label="Open a surface"
      data-surface-launcher-keys={props.keys}
    />
  );
}

const stopBindings = DEFAULT_RESOLVED_KEYBINDINGS.filter(
  (binding) => binding.command === "thread.stop",
);

// The chat's shortcut listener registers when the chat mounts, so a launcher that opens
// later registers after it. Tests mount the chat first and add the launcher by rerendering.
function Chat(props: {
  disabled?: boolean;
  composerKeys: string[];
  readContext?: () => void;
  launcher?: { keys: string; received: string[] };
  finds?: string[];
  scriptKeybindings?: ResolvedKeybindingsConfig;
  scriptsRan?: string[];
  previewFocus?: boolean;
}) {
  useChatShortcuts({
    enabled: true,
    keybindings: [ctrl("f", "chat.find")],
    scriptKeybindings: props.scriptKeybindings ?? [],
    getShortcutContext: () => {
      props.readContext?.();
      return {
        ...shortcutContext,
        previewFocus: props.previewFocus ?? shortcutContext.previewFocus,
      };
    },
    threadFindActive: false,
    // Type-to-focus only calls insertTextAtEnd, so the stand-in composer implements just that.
    composerRef: {
      current: {
        insertTextAtEnd: (key: string) => {
          props.composerKeys.push(key);
          return true;
        },
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: { "chat.find": () => void props.finds?.push("main") },
    fallback: (command) =>
      props.scriptsRan ? () => void props.scriptsRan?.push(command) : undefined,
  });
  return props.launcher ? <Launcher {...props.launcher} /> : null;
}

// router: false because the chat shortcuts and the launcher stand-in never navigate.
const options = { router: false } as const;

it("leaves the launcher's letters to the launcher, in either case", async () => {
  const composerKeys: string[] = [];
  const received: string[] = [];
  await using screen = await render(<Chat composerKeys={composerKeys} />, options);
  await screen.rerender(<Chat composerKeys={composerKeys} launcher={{ keys: "BT", received }} />);

  await userEvent.keyboard("tT");

  expect(received).toEqual(["t", "T"]);
  expect(composerKeys).toEqual([]);
});

it("still types other letters into the composer while the launcher is open", async () => {
  const composerKeys: string[] = [];
  const received: string[] = [];
  await using screen = await render(<Chat composerKeys={composerKeys} />, options);
  await screen.rerender(<Chat composerKeys={composerKeys} launcher={{ keys: "BT", received }} />);

  await userEvent.keyboard("a");

  expect(composerKeys).toEqual(["a"]);
  expect(received).toEqual([]);
});

it("does not hijack typing into the composer while the preview panel has focus", async () => {
  const composerKeys: string[] = [];
  await using _screen = await render(<Chat composerKeys={composerKeys} previewFocus />, options);

  await userEvent.keyboard("a");

  expect(composerKeys).toEqual([]);
});

it("leaves a non-Latin launcher letter to the launcher by its physical key", async () => {
  const composerKeys: string[] = [];
  const received: string[] = [];
  await using screen = await render(<Chat composerKeys={composerKeys} />, options);
  await screen.rerender(<Chat composerKeys={composerKeys} launcher={{ keys: "BT", received }} />);

  // Playwright cannot press a key its US layout lacks, so send what a Ukrainian T key sends.
  const event = new KeyboardEvent("keydown", {
    key: "\u0435",
    code: "KeyT",
    bubbles: true,
    cancelable: true,
  });
  (document.activeElement ?? document.body).dispatchEvent(event);

  expect(composerKeys).toEqual([]);
  expect(received).toEqual(["\u0435"]);
});

it.each([
  { key: "b", code: "KeyN", composer: [], launcher: ["b"] },
  { key: "x", code: "KeyB", composer: ["x"], launcher: [] },
  { key: "è", code: "KeyT", composer: ["è"], launcher: [] },
])("routes $key on $code by the typed letter", async ({ key, code, composer, launcher }) => {
  const composerKeys: string[] = [];
  const received: string[] = [];
  await using screen = await render(<Chat composerKeys={composerKeys} />, options);
  await screen.rerender(<Chat composerKeys={composerKeys} launcher={{ keys: "BT", received }} />);

  const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(event);

  expect(composerKeys).toEqual(composer);
  expect(received).toEqual(launcher);
});

function UnavailableTerminalCommand({
  command,
  owner,
}: {
  command: KeybindingCommand;
  owner: "drawer" | "right-panel" | null;
}) {
  useChatShortcuts({
    enabled: true,
    keybindings: compileResolvedKeybindingsConfig([
      { key: command === "terminal.previous" ? "cmd+shift+[" : "cmd+shift+]", command },
    ]),
    scriptKeybindings: [],
    getShortcutContext: () => ({ ...shortcutContext, terminalFocus: owner !== null }),
    threadFindActive: false,
    composerRef: { current: null },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: { [command]: () => false },
    fallback: () => undefined,
  });
  return (
    <div data-terminal-owner={owner ?? undefined}>
      <input ref={focusOnMount} />
    </div>
  );
}

it.each([
  ["terminal.previous", "drawer", true],
  ["terminal.next", "drawer", true],
  ["terminal.new", "drawer", false],
  ["terminal.previous", "right-panel", true],
  ["terminal.next", "right-panel", true],
  ["terminal.previous", null, false],
  ["terminal.next", null, false],
] as const)("handles unavailable %s with focus owner %s", async (command, owner, prevented) => {
  await using screen = await render(
    <UnavailableTerminalCommand command={command} owner={owner} />,
    options,
  );
  const input = screen.container.querySelector("input")!;
  const received: string[] = [];
  input.addEventListener("keydown", (event) => received.push(event.key));
  const previous = command === "terminal.previous";
  const key = previous ? "{" : "}";
  const event = new KeyboardEvent("keydown", {
    key,
    code: previous ? "BracketLeft" : "BracketRight",
    shiftKey: true,
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  input.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(prevented);
  expect(received).toEqual(prevented ? [] : [key]);
});

const sideChatKeybindings: ResolvedKeybindingsConfig = [
  ...stopBindings,
  ctrl("m", "modelPicker.toggle", true),
  ctrl("x", "thread.stop", true),
  // The default find rule, with ctrl for mod so it matches on every platform.
  ...compileResolvedKeybindingsConfig([
    { key: "ctrl+f", command: "chat.find", when: "!terminalFocus && !previewFocus" },
  ]),
];

// A side chat in the main chat's right panel: no window listeners, only its pane's find and its
// composer's own chords. Passing `findCloses` opens its find.
function SideChat(props: {
  toggles: string[];
  stops: string[];
  finds?: string[];
  findCloses?: string[];
}) {
  const [composerElement, setComposerElement] = useState<HTMLDivElement | null>(null);
  useChatShortcuts({
    enabled: false,
    embedded: true,
    composerElement,
    keybindings: sideChatKeybindings,
    scriptKeybindings: [],
    getShortcutContext: () => ({ ...shortcutContext, previewFocus: isPreviewFocused() }),
    threadFindActive: props.findCloses !== undefined,
    composerRef: {
      current: {
        isModelPickerOpen: () => false,
        toggleModelPicker: () => props.toggles.push("model"),
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => void props.findCloses?.push("side"),
    commands: {
      "thread.stop": () => void props.stops.push("stop"),
      "chat.find": () => void props.finds?.push("side"),
    },
    fallback: () => undefined,
  });
  return (
    <>
      <div data-preview-panel-mode="inline">
        <div data-side-chat-pane>
          <input aria-label="Side chat find" />
          <div tabIndex={0} aria-label="Side chat timeline">
            Conversation
          </div>
          <div ref={setComposerElement}>
            <textarea aria-label="Side chat composer" />
          </div>
        </div>
      </div>
      <textarea aria-label="Main composer" />
    </>
  );
}

it("runs a side chat's composer chords only from its composer, and never thread commands", async () => {
  const toggles: string[] = [];
  const stops: string[] = [];
  await using screen = await render(<SideChat toggles={toggles} stops={stops} />, options);

  await userEvent.click(screen.getByLabelText("Side chat composer"));
  await userEvent.keyboard("{Control>}{Shift>}MX{/Shift}{/Control}");
  await userEvent.click(screen.getByLabelText("Main composer"));
  await userEvent.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");

  expect(toggles).toEqual(["model"]);
  expect(stops).toEqual([]);
});

it("opens the side chat's own find for mod+F anywhere in its pane, not the main chat's", async () => {
  const finds: string[] = [];
  await using screen = await render(
    <>
      <Chat composerKeys={[]} finds={finds} />
      <SideChat toggles={[]} stops={[]} finds={finds} />
    </>,
    options,
  );

  await userEvent.click(screen.getByLabelText("Side chat composer"));
  await userEvent.keyboard("{Control>}f{/Control}");
  await userEvent.click(screen.getByLabelText("Side chat timeline"));
  await userEvent.keyboard("{Control>}f{/Control}");

  expect(finds).toEqual(["side", "side"]);
});

it("closes the side chat's find for Escape in its find input and elsewhere in its pane", async () => {
  const findCloses: string[] = [];
  await using screen = await render(
    <SideChat toggles={[]} stops={[]} findCloses={findCloses} />,
    options,
  );
  // Stands in for the narrow right panel sheet, which also closes on an Escape that reaches it.
  const sheetEscapes: string[] = [];
  const onSheetKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") sheetEscapes.push("sheet");
  };
  document.addEventListener("keydown", onSheetKeyDown);
  using _sheet = {
    [Symbol.dispose]: () => document.removeEventListener("keydown", onSheetKeyDown),
  };

  await userEvent.click(screen.getByLabelText("Side chat find"));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByLabelText("Side chat timeline"));
  await userEvent.keyboard("{Escape}");

  expect(findCloses).toEqual(["side", "side"]);
  expect(sheetEscapes).toEqual([]);
});

const ctrlAlt = (key: string, command: KeybindingCommand) => ({
  command,
  shortcut: { key, metaKey: false, ctrlKey: true, shiftKey: false, altKey: true, modKey: false },
});

// The main chat's window listener while focus sits in a side chat pane in its right panel.
function ChatWithSideChatPane(props: { ran: string[]; disabled?: boolean }) {
  useChatShortcuts({
    enabled: !props.disabled,
    keybindings: [
      ...stopBindings,
      ctrlAlt("b", "rightPanel.toggle"),
      ctrlAlt("k", "rightPanel.close"),
      ctrlAlt("e", "rightPanel.toggleMaximized"),
      ctrl("j", "terminal.toggle"),
      ctrl("x", "thread.stop", true),
    ],
    scriptKeybindings: [],
    getShortcutContext: () => shortcutContext,
    threadFindActive: false,
    composerRef: {
      current: {
        insertTextAtEnd: (key: string) => {
          props.ran.push(`typed ${key}`);
          return true;
        },
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {
      "rightPanel.toggle": () => void props.ran.push("toggle"),
      "rightPanel.close": () => void props.ran.push("close"),
      "rightPanel.toggleMaximized": () => void props.ran.push("maximize"),
      "terminal.toggle": () => void props.ran.push("terminal"),
      "thread.stop": () => void props.ran.push("stop"),
    },
    fallback: () => undefined,
  });
  return (
    <div data-side-chat-pane>
      <div role="region" aria-label="Conversation" tabIndex={0}>
        A side chat message
      </div>
      <textarea aria-label="Message Side chat" />
    </div>
  );
}

it("runs right panel commands from inside a side chat pane, but not thread commands", async () => {
  const ran: string[] = [];
  await using screen = await render(<ChatWithSideChatPane ran={ran} />, options);

  await userEvent.click(screen.getByLabelText("Message Side chat"));
  await userEvent.keyboard("{Control>}{Alt>}BK{/Alt}{/Control}");
  await userEvent.keyboard("{Control>}{Shift>}X{/Shift}{/Control}");
  await userEvent.click(screen.getByRole("region", { name: "Conversation" }));
  await userEvent.keyboard("{Control>}{Alt>}B{/Alt}{/Control}");
  await userEvent.keyboard("q");

  expect(ran).toEqual(["toggle", "close", "toggle"]);
});

it("leaves right panel shortcuts alone while a context menu is open", async () => {
  const ran: string[] = [];
  await using _screen = await render(<ChatWithSideChatPane ran={ran} />, options);
  const menu = showContextMenuFallback([{ id: "close", label: "Close" }]);
  try {
    await expect.element(page.getByRole("menu", { name: "Context menu" })).toBeVisible();
    await userEvent.keyboard("{Control>}{Alt>}BK{/Alt}{/Control}");
    await userEvent.keyboard("{Control>}{Shift>}X{/Shift}{/Control}");
    expect(ran).toEqual(["stop"]);
  } finally {
    dismissContextMenu();
    await menu;
  }
});

it("leaves the right panel and terminal alone while a dialog is open", async () => {
  const ran: string[] = [];
  const view = (dialogOpen: boolean) => (
    <>
      <ChatWithSideChatPane ran={ran} />
      <RightPanelSheet open={!dialogOpen} animationDurationMs={0} onClose={() => {}}>
        <div>Panel</div>
      </RightPanelSheet>
      {dialogOpen ? (
        <Dialog open>
          <DialogPopup aria-label="Commit changes">
            <input aria-label="Commit message" />
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
  await using screen = await render(view(true), options);
  await expect.element(page.getByLabelText("Commit message")).toHaveFocus();
  await userEvent.keyboard("{Control>}{Alt>}BKE{/Alt}{/Control}");
  await userEvent.keyboard("{Control>}j{/Control}");
  await userEvent.keyboard("{Control>}{Shift>}X{/Shift}{/Control}");
  expect(ran).toEqual(["stop"]);

  await screen.rerender(view(false));
  await expect
    .element(page.getByRole("dialog", { name: "Commit changes" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("dialog", { name: "Workspace panel" })).toBeVisible();
  await userEvent.keyboard("{Control>}{Alt>}BKE{/Alt}{/Control}");
  await userEvent.keyboard("{Control>}j{/Control}");
  expect(ran).toEqual(["stop", "toggle", "close", "terminal"]);
});

it("lets Escape close the narrow right panel instead of stopping the thread", async () => {
  const ran: string[] = [];
  function ChatWithEscapeStop() {
    const [open, setOpen] = useState(true);
    useChatShortcuts({
      enabled: true,
      keybindings: compileResolvedKeybindingsConfig([{ key: "escape", command: "thread.stop" }]),
      scriptKeybindings: [],
      getShortcutContext: () => shortcutContext,
      threadFindActive: false,
      composerRef: { current: null },
      branchToolbarRef: { current: null },
      closeThreadFind: () => {},
      commands: { "thread.stop": () => void ran.push("stop") },
      fallback: () => undefined,
    });
    return (
      <RightPanelSheet
        open={open}
        animationDurationMs={0}
        onClose={() => {
          ran.push("close");
          setOpen(false);
        }}
      >
        <button type="button">Close Files</button>
      </RightPanelSheet>
    );
  }
  await using _screen = await render(<ChatWithEscapeStop />, options);
  const panel = page.getByRole("dialog", { name: "Workspace panel" });
  const closeFiles = panel.getByRole("button", { name: "Close Files" });
  (closeFiles.element() as HTMLElement).focus();
  await expect.element(closeFiles).toHaveFocus();

  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() => expect(ran).toEqual(["close"]));
  await expect.element(panel).not.toBeInTheDocument();

  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() => expect(ran).toEqual(["close", "stop"]));
});

it.each(["video", "audio"] as const)(
  "leaves keys to a focused %s player with controls",
  async (media) => {
    const composerKeys: string[] = [];
    await using _screen = await render(
      <>
        <Chat composerKeys={composerKeys} />
        {media === "video" ? (
          <video ref={focusOnMount} controls />
        ) : (
          <audio ref={focusOnMount} controls />
        )}
      </>,
      options,
    );

    await userEvent.keyboard(" m");
    expect(composerKeys).toEqual([]);

    (document.activeElement as HTMLElement).blur();
    await userEvent.keyboard("a");
    expect(composerKeys).toEqual(["a"]);
  },
);

it("leaves keys alone while a fallback context menu is open", async () => {
  const composerKeys: string[] = [];
  await using screen = await render(
    <>
      <Chat composerKeys={composerKeys} />
      <div ref={focusOnMount} role="menu" data-context-menu="true" tabIndex={-1} />
    </>,
    options,
  );

  await userEvent.keyboard("a");
  expect(composerKeys).toEqual([]);

  await screen.rerender(<Chat composerKeys={composerKeys} />);
  await userEvent.keyboard("a");
  expect(composerKeys).toEqual(["a"]);
});

it("leaves project-script shortcuts alone inside a keybinding capture field", async () => {
  const scriptsRan: string[] = [];
  const prevented: boolean[] = [];
  await using screen = await render(
    <>
      <Chat
        composerKeys={[]}
        scriptKeybindings={[ctrl("y", "script.build.run", true)]}
        scriptsRan={scriptsRan}
      />
      <input
        ref={focusOnMount}
        aria-label="Keybinding"
        data-keybinding-capture=""
        readOnly
        onKeyDown={(event) => {
          if (event.key.toLowerCase() === "y") prevented.push(event.defaultPrevented);
        }}
      />
      <button type="button">Outside</button>
    </>,
    options,
  );

  await userEvent.keyboard("{Control>}{Shift>}Y{/Shift}{/Control}");
  expect(scriptsRan).toEqual([]);
  expect(prevented).toEqual([false]);

  await userEvent.click(screen.getByRole("button", { name: "Outside" }));
  await userEvent.keyboard("{Control>}{Shift>}Y{/Shift}{/Control}");
  expect(scriptsRan).toEqual(["script.build.run"]);
});

it("closes an open menu when modelPicker.toggle opens and toggles the picker off on a second press", async () => {
  function MenuAndPicker() {
    const [open, setOpen] = useState(false);
    const searchInputRef = useRef<HTMLInputElement | null>(null);
    useChatShortcuts({
      enabled: true,
      keybindings: [ctrl("m", "modelPicker.toggle", true)],
      scriptKeybindings: [],
      getShortcutContext: () => shortcutContext,
      threadFindActive: false,
      composerRef: {
        current: {
          isModelPickerOpen: () => open,
          toggleModelPicker: () => setOpen((wasOpen) => !wasOpen),
        } as Partial<ChatComposerHandle> as ChatComposerHandle,
      },
      branchToolbarRef: { current: null },
      closeThreadFind: () => {},
      commands: {},
      fallback: () => undefined,
    });
    const composerFormRef = useRef<HTMLFormElement>(null);
    return (
      <>
        <Menu>
          <MenuTrigger>Actions</MenuTrigger>
          <MenuPopup>
            <MenuItem>Rename</MenuItem>
          </MenuPopup>
        </Menu>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverPopup initialFocus={searchInputRef}>
            <input ref={searchInputRef} placeholder="Search models..." />
          </PopoverPopup>
        </Popover>
      </>
    );
  }

  await using screen = await render(<MenuAndPicker />, options);
  await userEvent.click(screen.getByRole("button", { name: "Actions" }));
  const item = page.getByRole("menuitem", { name: "Rename" });
  await expect.element(item).toBeVisible();

  await userEvent.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
  const searchInput = page.getByPlaceholder("Search models...");
  await expect.element(item).not.toBeInTheDocument();
  await expect.element(searchInput).toHaveFocus();

  await userEvent.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");
  await expect.element(searchInput).not.toBeInTheDocument();
});

it("skips reading shortcut context when typing in a normal input", async () => {
  const readContext = vi.fn();
  await using screen = await render(
    <>
      <Chat composerKeys={[]} readContext={readContext} />
      <input aria-label="typing" />
    </>,
    options,
  );
  await screen.getByRole("textbox", { name: "typing" }).click();
  await userEvent.keyboard("a");
  expect(readContext).not.toHaveBeenCalled();
});

function ChatWithFindBar(props: { branchOpens: string[]; steps: number[]; closed?: boolean }) {
  const stepRef = useChatShortcuts({
    enabled: true,
    keybindings: [ctrl("g", "composer.branch", true)],
    scriptKeybindings: [],
    getShortcutContext: () => shortcutContext,
    threadFindActive: !props.closed,
    composerRef: { current: null },
    branchToolbarRef: {
      // The stand-in branch toolbar implements only the method this test invokes.
      current: {
        openBranchPicker: () => void props.branchOpens.push("open"),
      } as Partial<BranchToolbarHandle> as BranchToolbarHandle,
    },
    closeThreadFind: () => {},
    commands: {},
    fallback: () => undefined,
  });
  return (
    <>
      <textarea aria-label="Composer" />
      <ThreadFindBar
        open={!props.closed}
        stepRef={stepRef}
        query="clamp"
        matchCount={4}
        status={null}
        onRetry={() => {}}
        activeIndex={0}
        focusRequestId={0}
        onQueryChange={() => {}}
        onStep={(step) => props.steps.push(step)}
        onClose={() => {}}
      />
    </>
  );
}

it("retries a failed thread search on Enter without stepping through stale matches", async () => {
  const retry = vi.fn();
  const step = vi.fn();
  const stepRef = { current: null };
  await using screen = await render(
    <ThreadFindBar
      open
      stepRef={stepRef}
      query="clamp"
      matchCount={4}
      status="error"
      onRetry={retry}
      activeIndex={0}
      focusRequestId={0}
      onQueryChange={() => {}}
      onStep={step}
      onClose={() => {}}
    />,
    options,
  );
  await expect.element(screen.getByRole("button", { name: "Next match" })).toBeDisabled();
  await userEvent.keyboard("{Enter}");
  expect(retry).toHaveBeenCalledOnce();
  expect(step).not.toHaveBeenCalled();
  expect(stepRef.current).toBeNull();
});

function ChatWithTimelineSelection() {
  useChatShortcuts({
    enabled: true,
    keybindings: [],
    scriptKeybindings: [],
    getShortcutContext: () => shortcutContext,
    threadFindActive: false,
    threadFindKey: "env-1:thread-1",
    composerRef: { current: null },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {},
    fallback: () => undefined,
  });
  return (
    <div data-thread-find-key="env-1:thread-1">
      <p>clamp the value</p>
    </div>
  );
}

it("uses the timeline selection for Find on Cmd+E without opening it", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  closeThreadFind();
  await using screen = await render(<ChatWithTimelineSelection />, options);
  const text = screen.getByText("clamp the value").element().firstChild!;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 5);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  await userEvent.keyboard("{Meta>}e{/Meta}");
  expect(useThreadFindStore.getState()).toMatchObject({
    threadKey: null,
    seed: { threadKey: "env-1:thread-1", query: "clamp" },
  });
  closeThreadFind();
});

it("runs a custom Cmd+E binding while conversation text is selected", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const scriptsRan: string[] = [];
  const scriptKeybindings = compileResolvedKeybindingsConfig([
    { key: "mod+e", command: "script.dev.run" },
  ]);
  await using screen = await render(
    <>
      <Chat composerKeys={[]} scriptKeybindings={scriptKeybindings} scriptsRan={scriptsRan} />
      <div data-thread-find-key="env-1:thread-1">
        <p>clamp</p>
      </div>
    </>,
    options,
  );
  await userEvent.keyboard("{Meta>}e{/Meta}");
  expect(scriptsRan).toEqual(["script.dev.run"]);

  await userEvent.dblClick(screen.getByText("clamp"));
  expect(document.getSelection()?.toString()).toBe("clamp");
  await userEvent.keyboard("{Meta>}e{/Meta}");
  expect(scriptsRan).toEqual(["script.dev.run", "script.dev.run"]);
});

it("steps an open find before the branch picker even after focus leaves the input", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const branchOpens: string[] = [];
  const steps: number[] = [];
  await using screen = await render(
    <ChatWithFindBar branchOpens={branchOpens} steps={steps} />,
    options,
  );
  await userEvent.click(screen.getByRole("searchbox", { name: "Find in thread" }));
  await userEvent.keyboard("{Control>}g{/Control}");
  await userEvent.keyboard("{Control>}{Shift>}G{/Shift}{/Control}");
  expect(steps).toEqual([1, -1]);
  expect(branchOpens).toEqual([]);

  await userEvent.click(screen.getByRole("button", { name: "Previous match" }));
  steps.length = 0;
  await userEvent.keyboard("{Control>}{Shift>}G{/Shift}{/Control}");
  expect(steps).toEqual([-1]);

  const composer = screen.getByRole("textbox", { name: "Composer" });
  await userEvent.click(composer);
  await userEvent.keyboard("{Control>}g{/Control}");
  await userEvent.keyboard("{Control>}{Shift>}G{/Shift}{/Control}");
  expect(steps).toEqual([-1, 1, -1]);
  await expect.element(composer).toHaveFocus();
  expect(branchOpens).toEqual([]);

  await screen.rerender(<ChatWithFindBar closed branchOpens={branchOpens} steps={steps} />);
  await userEvent.keyboard("{Control>}{Shift>}G{/Shift}{/Control}");
  expect(branchOpens).toEqual(["open"]);
});

function ProseMirrorComposer() {
  const mount = (element: HTMLDivElement | null) => {
    if (!element) return;
    const schema = new Schema({
      nodes: {
        doc: { content: "paragraph+" },
        paragraph: { content: "text*", toDOM: () => ["p", 0] },
        text: {},
      },
    });
    const view = new EditorView(element, {
      state: EditorState.create({ schema }),
      attributes: { "aria-label": "Composer" },
      handleDOMEvents: { keydown: (_view, event) => event.key === "Escape" },
    });
    return () => view.destroy();
  };
  return <div ref={mount} />;
}

it("stops the run on bare Escape from an empty ProseMirror composer", async () => {
  const stops: string[] = [];
  const claim = (event: KeyboardEvent) => event.preventDefault();
  window.addEventListener("keydown", claim, { once: true });
  using _claim = { [Symbol.dispose]: () => window.removeEventListener("keydown", claim) };
  function ChatWithComposer() {
    useChatShortcuts({
      enabled: true,
      keybindings: stopBindings,
      scriptKeybindings: [],
      getShortcutContext: (target) => {
        const composer = target instanceof HTMLElement && target.classList.contains("ProseMirror");
        return {
          ...shortcutContext,
          composerFocus: composer,
          composerEmpty: composer && !target.textContent,
        };
      },
      threadFindActive: false,
      composerRef: { current: null },
      branchToolbarRef: { current: null },
      closeThreadFind: () => {},
      commands: { "thread.stop": () => void stops.push("main") },
      fallback: () => undefined,
    });
    return <ProseMirrorComposer />;
  }
  await using screen = await render(<ChatWithComposer />, options);
  await userEvent.click(screen.getByLabelText("Composer"));
  await userEvent.keyboard("{Escape}");
  expect(stops).toEqual([]);
  await userEvent.keyboard("{Escape}");
  expect(stops).toEqual(["main"]);
});

it("does not type an IME processing key into the composer before composition starts", async () => {
  const composerKeys: string[] = [];
  await using _screen = await render(<Chat composerKeys={composerKeys} />, options);
  const key = new KeyboardEvent("keydown", {
    key: "a",
    code: "KeyA",
    keyCode: 229,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(false);
  expect(composerKeys).toEqual([]);
});
