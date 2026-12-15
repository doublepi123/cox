import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { render } from "../../../test/render";
import { composerFloatingLayerProps } from "./composerEventScope";
import type { ChatComposerHandle } from "./ChatComposer";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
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

const keybindings: ResolvedKeybindingsConfig = compileResolvedKeybindingsConfig([
  { key: "ctrl+shift+m", command: "modelPicker.toggle" },
  { key: "ctrl+shift+q", command: "thread.steerQueuedMessage" },
]);

const baseComposerHandle: ChatComposerHandle = {
  ownerDocument: () => document,
  focusAtEnd: () => {},
  focusAt: () => {},
  addDroppedFiles: () => {},
  attachFilesToThread: () => null,
  getAttachmentTargetKey: () => "",
  attachmentLimitFor: () => null,
  addDroppedFolders: () => {},
  hasPendingAttachments: () => false,
  insertTextAtEnd: () => false,
  pasteTextAtEnd: () => false,
  citeAssistantText: () => false,
  openModelPicker: () => {},
  stepReasoningEffort: () => {},
  toggleModelPicker: () => {},
  openControl: () => {},
  isModelPickerOpen: () => false,
  isCaretAtStart: () => false,
  compactContext: () => {},
  readSnapshot: () => ({ value: "", cursor: 0, expandedCursor: 0, contextIds: [] }),
  resetCursorState: () => {},
  addTerminalContext: () => {},
  getSendContext: () => {
    throw new Error("Not used by shortcut ownership tests");
  },
  validateProviderInput: () => false,
  setMultipleModelSelections: () => {},
};

function ChatShortcuts({ handled }: { handled: string[] }) {
  useChatShortcuts({
    enabled: true,
    keybindings,
    scriptKeybindings: [],
    getShortcutContext: () => shortcutContext,
    threadFindActive: false,
    composerRef: {
      current: {
        ...baseComposerHandle,
        toggleModelPicker: () => {
          handled.push("main-model");
        },
      },
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {
      "thread.steerQueuedMessage": () => {
        handled.push("main-queue");
      },
    },
    fallback: () => undefined,
  });
  return null;
}

function SideChatShortcuts({ handled }: { handled: string[] }) {
  const [composerElement, setComposerElement] = useState<HTMLDivElement | null>(null);
  const [composerPopupOpen, setComposerPopupOpen] = useState(false);
  const [threadPopupOpen, setThreadPopupOpen] = useState(false);
  useChatShortcuts({
    enabled: false,
    embedded: true,
    composerElement,
    keybindings,
    scriptKeybindings: [],
    getShortcutContext: () => shortcutContext,
    threadFindActive: false,
    composerRef: {
      current: {
        ...baseComposerHandle,
        toggleModelPicker: () => {
          handled.push("side-model");
        },
      },
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {
      "thread.steerQueuedMessage": () => {
        handled.push("side-queue");
      },
    },
    fallback: () => undefined,
  });
  return (
    <div data-side-chat-pane>
      <div ref={setComposerElement}>
        <textarea aria-label="Side chat composer" />
      </div>
      <Popover open={composerPopupOpen} onOpenChange={setComposerPopupOpen}>
        <PopoverTrigger>Composer options</PopoverTrigger>
        <PopoverPopup {...composerFloatingLayerProps}>
          <input aria-label="Composer popup" />
        </PopoverPopup>
      </Popover>
      <Popover open={threadPopupOpen} onOpenChange={setThreadPopupOpen}>
        <PopoverTrigger>Thread options</PopoverTrigger>
        <PopoverPopup>
          <input aria-label="Thread popup" />
        </PopoverPopup>
      </Popover>
    </div>
  );
}

const options = { router: false } as const;

it("routes a side chat queued-message shortcut to that side chat", async () => {
  const handled: string[] = [];
  await using screen = await render(
    <>
      <ChatShortcuts handled={handled} />
      <SideChatShortcuts handled={handled} />
    </>,
    options,
  );

  await userEvent.click(screen.getByLabelText("Side chat composer"));
  await userEvent.keyboard("{Control>}{Shift>}Q{/Shift}{/Control}");

  expect(handled).toEqual(["side-queue"]);
});

it("routes a composer popup shortcut to its side chat owner", async () => {
  const handled: string[] = [];
  await using screen = await render(
    <>
      <ChatShortcuts handled={handled} />
      <SideChatShortcuts handled={handled} />
    </>,
    options,
  );

  await userEvent.click(screen.getByRole("button", { name: "Composer options" }));
  await userEvent.click(screen.getByLabelText("Composer popup"));
  await userEvent.keyboard("{Control>}{Shift>}M{/Shift}{/Control}");

  expect(handled).toEqual(["side-model"]);
});

it("leaves shortcuts in a side chat thread popup unhandled", async () => {
  const handled: string[] = [];
  await using screen = await render(
    <>
      <ChatShortcuts handled={handled} />
      <SideChatShortcuts handled={handled} />
    </>,
    options,
  );

  await userEvent.click(screen.getByRole("button", { name: "Thread options" }));
  await userEvent.click(screen.getByLabelText("Thread popup"));
  await userEvent.keyboard("{Control>}{Shift>}Q{/Shift}{/Control}");

  expect(handled).toEqual([]);
});
