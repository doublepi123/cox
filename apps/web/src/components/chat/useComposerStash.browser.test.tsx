import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";
import {
  EnvironmentId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import {
  collectAssistantCitations,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { dismissContextMenu, showContextMenuFallback } from "../../contextMenuFallback";
import { useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import { ToastProvider, toastManager } from "../ui/toast";
import {
  DraftId,
  hydrateImagesFromPersisted,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { fileContextReference } from "../../lib/composerContextRecords";
import {
  collectInlineContextIds,
  formatInlineContextReference,
} from "../../lib/composerContextReferences";

vi.mock(import("../../lib/attachmentUploadQueue"), async (original) => ({
  ...(await original()),
  verifyStashedAttachmentUpload: async ({ attachmentId }: { attachmentId: string }) =>
    attachmentId.startsWith("expired-")
      ? { status: "missing" as const }
      : { status: "verified" as const },
}));
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { isMacPlatform } from "../../lib/utils";
import {
  PROMPT_STASH_STORAGE_KEY,
  usePromptStashStore,
  writePromptStashStorageForTest,
} from "../../promptStashStore";
import {
  addPreparingComposerImages,
  countPreparingComposerImages,
  removePreparingComposerImages,
} from "./preparingComposerImages";
import { BackgroundThreadContext } from "./backgroundThread";
import { type QueuedMessageStashMove, useComposerStash } from "./useComposerStash";

type StashInput = Parameters<typeof useComposerStash>[0];

function Harness({ input }: { input: StashInput }) {
  useComposerStash(input);
  return null;
}

it("keeps the draft when stashing while a pasted image is still compressing", async () => {
  const target = DraftId.make("stash-preparing-image");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  addPreparingComposerImages(target, [
    {
      id: "pasted",
      name: "shot.png",
      file: new File(["png"], "shot.png", { type: "image/png" }),
    },
  ]);
  using _preparing = {
    [Symbol.dispose]: () => removePreparingComposerImages(target, new Set(["pasted"])),
  };
  const environmentId = EnvironmentId.make("stash-env");
  const promptRef = { current: "Describe this screenshot" };
  const input = {
    environmentId,
    composerDraftTarget: target,
    promptRef,
    readAttachmentDraft: () => ({ images: [], files: [] }),
    readTerminalContexts: () => [],
    routeThreadRef: { environmentId, threadId: ThreadId.make("stash-thread") },
    projectSelectionRequired: false,
    pendingUserInputs: [],
    activePendingProgress: null,
    prompt: promptRef.current,
    composerMenuOpen: false,
    isComposerCollapsedMobile: false,
    composerPreviewAnnotations: [],
    composerReviewComments: [],
    composerThreadContexts: [],
    attachmentTargetKey: target,
    isComposerDraftTargetOpen: () => true,
    composerEditorRef: { current: null },
    isRevertingCheckpoint: () => false,
    pendingThreadImportsRef: { current: new Map() },
    setComposerCursor: vi.fn(),
    setComposerTrigger: vi.fn(),
    importContextRecords: () => new Map(),
    expandMobileComposer: vi.fn(),
  } satisfies StashInput;
  await using _screen = await render(<Harness input={input} />);

  const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  await act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ...mod, bubbles: true, cancelable: true }),
    );
  });

  expect(usePromptStashStore.getState().entries).toEqual([]);
  expect(promptRef.current).toBe("Describe this screenshot");
  expect(countPreparingComposerImages(target)).toBe(1);
});

it("stashes a side chat's prompt when Mod+S is pressed inside its pane", async () => {
  const target = DraftId.make("stash-side-chat");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const environmentId = EnvironmentId.make("stash-env");
  const promptRef = { current: "Side chat question" };
  const input = {
    environmentId,
    composerDraftTarget: target,
    promptRef,
    readAttachmentDraft: () => ({ images: [], files: [] }),
    readTerminalContexts: () => [],
    routeThreadRef: { environmentId, threadId: ThreadId.make("stash-side-thread") },
    projectSelectionRequired: false,
    pendingUserInputs: [],
    activePendingProgress: null,
    prompt: promptRef.current,
    composerMenuOpen: false,
    isComposerCollapsedMobile: false,
    composerPreviewAnnotations: [],
    composerReviewComments: [],
    composerThreadContexts: [],
    attachmentTargetKey: target,
    isComposerDraftTargetOpen: () => true,
    composerEditorRef: { current: null },
    isRevertingCheckpoint: () => false,
    pendingThreadImportsRef: { current: new Map() },
    setComposerCursor: vi.fn(),
    setComposerTrigger: vi.fn(),
    importContextRecords: () => new Map(),
    expandMobileComposer: vi.fn(),
  } satisfies StashInput;
  // SideThreadPane renders an on-screen side chat this way.
  await using screen = await render(
    <BackgroundThreadContext value>
      <div data-side-chat-pane="stash-side-thread">
        <textarea aria-label="Side chat composer" data-testid="composer-editor" />
        <Harness input={input} />
      </div>
    </BackgroundThreadContext>,
  );

  const composer = screen.container.querySelector("textarea")!;
  composer.focus();
  const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  const held = new KeyboardEvent("keydown", {
    key: "s",
    ...mod,
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => {
    composer.dispatchEvent(held);
  });
  expect(held.defaultPrevented).toBe(true);
  expect(promptRef.current).toBe("Side chat question");
  expect(usePromptStashStore.getState().entries).toHaveLength(0);

  const event = new KeyboardEvent("keydown", { key: "s", ...mod, bubbles: true, cancelable: true });
  await act(() => {
    composer.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(true);
  await vi.waitFor(() => {
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Side chat question",
    ]);
  });
});

function queuedEditInput(
  target: ReturnType<typeof DraftId.make>,
  promptRef: { current: string },
  editingQueuedMessage?: NonNullable<StashInput["editingQueuedMessage"]>,
): StashInput {
  const environmentId = EnvironmentId.make("stash-env");
  return {
    environmentId,
    composerDraftTarget: target,
    promptRef,
    readAttachmentDraft: () => ({ images: [], files: [] }),
    readTerminalContexts: () => [],
    routeThreadRef: { environmentId, threadId: ThreadId.make("stash-queued-thread") },
    projectSelectionRequired: false,
    pendingUserInputs: [],
    activePendingProgress: null,
    prompt: promptRef.current,
    composerMenuOpen: false,
    isComposerCollapsedMobile: false,
    composerPreviewAnnotations: [],
    composerReviewComments: [],
    composerThreadContexts: [],
    attachmentTargetKey: target,
    isComposerDraftTargetOpen: () => true,
    composerEditorRef: { current: null },
    isRevertingCheckpoint: () => false,
    pendingThreadImportsRef: { current: new Map() },
    setComposerCursor: vi.fn(),
    setComposerTrigger: vi.fn(),
    importContextRecords: () => new Map(),
    expandMobileComposer: vi.fn(),
    ...(editingQueuedMessage ? { editingQueuedMessage } : {}),
  };
}

function pressStashShortcut() {
  const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "s", ...mod, bubbles: true, cancelable: true }),
  );
}

it("moves an edited queued message to the stash and ends the edit", async () => {
  const target = DraftId.make("stash-queued-edit");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const promptRef = { current: "Queued follow-up, edited" };
  const onMovedToStash = vi.fn(async (move: QueuedMessageStashMove) => {
    move.clearComposer();
    return true;
  });
  await using _screen = await render(
    <Harness
      input={queuedEditInput(target, promptRef, { canMoveToStash: true, onMovedToStash })}
    />,
  );

  await act(pressStashShortcut);

  await vi.waitFor(() => {
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Queued follow-up, edited",
    ]);
  });
  expect(onMovedToStash).toHaveBeenCalledTimes(1);
  expect(promptRef.current).toBe("");
});

it("restores the original assistant citation after stashing an edited queued reply", async () => {
  const target = DraftId.make("stash-queued-reply");
  const citation = {
    version: 1 as const,
    environmentId: EnvironmentId.make("stash-env"),
    threadId: ThreadId.make("cited-thread"),
    messageId: MessageId.make("original-answer"),
    text: "The previous answer",
    start: 0,
    end: 19,
    prefix: "",
    suffix: "",
  };
  const prompt = `${serializeAssistantCitation(citation)} Check the tests`;
  const promptRef = { current: prompt };
  using _cleanup = {
    [Symbol.dispose]: () => {
      useComposerDraftStore.getState().clearComposerContent(target);
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const onMovedToStash = vi.fn(async (move: QueuedMessageStashMove) => {
    move.clearComposer();
    return true;
  });
  await using screen = await render(
    <Harness
      input={queuedEditInput(target, promptRef, { canMoveToStash: true, onMovedToStash })}
    />,
  );
  await act(pressStashShortcut);
  await vi.waitFor(() => expect(promptRef.current).toBe(""));
  await screen.rerender(<RestoreHarness input={queuedEditInput(target, promptRef)} />);
  await act(() => screen.container.querySelector("button")!.click());
  await vi.waitFor(() => expect(promptRef.current).toBe(prompt));
  expect(collectAssistantCitations(promptRef.current).map(({ citation }) => citation)).toEqual([
    citation,
  ]);
});

it("leaves an edited queued message alone when the stash cannot hold all of it", async () => {
  const target = DraftId.make("stash-queued-edit-attachments");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const promptRef = { current: "Queued follow-up with a screenshot" };
  const onMovedToStash = vi.fn();
  await using _screen = await render(
    <Harness
      input={queuedEditInput(target, promptRef, { canMoveToStash: false, onMovedToStash })}
    />,
  );

  await act(pressStashShortcut);

  expect(usePromptStashStore.getState().entries).toEqual([]);
  expect(onMovedToStash).not.toHaveBeenCalled();
  expect(promptRef.current).toBe("Queued follow-up with a screenshot");
});

function RestoreHarness({ input }: { input: StashInput }) {
  const { restoreStashEntryStable, stashQueue } = useComposerStash(input);
  return (
    <button type="button" onClick={() => void restoreStashEntryStable(stashQueue[0]!)}>
      Restore
    </button>
  );
}

it("keeps a stashed prompt in the stash and preserves the thread draft while a question is open", async () => {
  const target = DraftId.make("stash-restore-during-question");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  useComposerDraftStore.getState().setPrompt(target, "Unsent draft before question");
  usePromptStashStore.getState().stashEntry({
    id: "stash-plain-during-question",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: "Follow up after the question",
    attachments: [],
    droppedImageNames: [],
  });
  const promptRef = { current: "" };
  const input: StashInput = {
    ...queuedEditInput(target, promptRef),
    pendingUserInputs: [
      {
        requestId: RuntimeRequestId.make("request-stash-question"),
        createdAt: "2026-01-01T00:00:00.000Z",
        questions: [
          {
            id: "scope",
            header: "Scope",
            question: "Which file should change?",
            options: [{ label: "Strict", description: "Strict schema" }],
            multiSelect: false,
          },
        ],
        responseCapability: "live",
        dismissible: false,
      },
    ],
  };
  await using screen = await render(
    <ToastProvider timeout={0}>
      <RestoreHarness input={input} />
    </ToastProvider>,
  );

  await act(() => {
    screen.container.querySelector("button")!.click();
  });

  await vi.waitFor(() => {
    expect(document.body.textContent).toContain(
      "Restore this prompt after the agent's question is answered.",
    );
  });
  expect(usePromptStashStore.getState().entries.map((stashed) => stashed.prompt)).toEqual([
    "Follow up after the question",
  ]);
  expect(useComposerDraftStore.getState().getComposerDraft(target)?.prompt).toBe(
    "Unsent draft before question",
  );
  expect(promptRef.current).toBe("");
});

it("reports a failed file upload instead of asking to wait when stashing", async () => {
  const target = DraftId.make("stash-failed-upload");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  const environmentId = EnvironmentId.make("stash-env");
  const file = {
    id: "stash-failed-file",
    type: "file" as const,
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 5,
    file: new File(["notes"], "notes.txt", { type: "text/plain" }),
  };
  const uploadingFile = { ...file, id: "stash-uploading-file" };
  const previousUploads = useAttachmentUploadStore.getState().uploadsByImageId;
  using _uploads = {
    [Symbol.dispose]: () =>
      useAttachmentUploadStore.setState({ uploadsByImageId: previousUploads }),
  };
  useAttachmentUploadStore.setState({
    uploadsByImageId: {
      [uploadingFile.id]: { status: "uploading", environmentId, progress: 0 },
      [file.id]: { status: "failed", environmentId, reason: "Upload failed" },
    },
  });
  const promptRef = { current: "Summarize these notes" };
  const input: StashInput = {
    ...queuedEditInput(target, promptRef),
    readAttachmentDraft: () => ({ images: [], files: [uploadingFile, file] }),
  };
  await using _screen = await render(<Harness input={input} />);
  using toast = vi.spyOn(toastManager, "add").mockImplementation(() => "stash-toast");

  await act(pressStashShortcut);

  expect(toast).toHaveBeenCalledWith({
    type: "error",
    title: "Retry or remove failed file uploads before stashing this prompt",
  });
  expect(usePromptStashStore.getState().entries).toEqual([]);
  expect(promptRef.current).toBe("Summarize these notes");
});

it("leaves the composer draft alone on Mod+S while a file editor outside the composer has focus", async () => {
  const target = DraftId.make("stash-outside-editor");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const promptRef = { current: "Draft in composer" };
  await using screen = await render(<Harness input={queuedEditInput(target, promptRef)} />);
  // The file editor is a contenteditable inside a shadow root, so its key events target the host.
  const host = document.createElement("diffs-container");
  const editor = document.createElement("div");
  editor.contentEditable = "true";
  host.attachShadow({ mode: "open" }).append(editor);
  screen.container.append(host);
  editor.focus();

  const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  const event = new KeyboardEvent("keydown", {
    key: "s",
    ...mod,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  await act(() => {
    editor.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);

  promptRef.current = "Draft stashed from the composer";
  await act(pressStashShortcut);
  await vi.waitFor(() => {
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Draft stashed from the composer",
    ]);
  });
});

it("leaves the stash and focus alone on Mod+S while a dialog or context menu is open", async () => {
  const target = DraftId.make("stash-open-layers");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  using _contextMenu = { [Symbol.dispose]: () => dismissContextMenu(false) };
  usePromptStashStore.getState().stashEntry({
    id: "stash-existing",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: "Saved prompt",
    attachments: [],
    droppedImageNames: [],
  });
  const promptRef = { current: "" };
  const input = queuedEditInput(target, promptRef);

  await using screen = await render(
    <>
      <div data-testid="composer" tabIndex={-1} />
      <Harness input={input} />
      <div role="dialog" data-slot="dialog-popup" data-open="">
        <input aria-label="Name" />
      </div>
    </>,
  );

  const frames: FrameRequestCallback[] = [];
  using _frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return 0;
  });

  const dispatchModS = async (el: EventTarget) => {
    const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    const event = new KeyboardEvent("keydown", {
      key: "s",
      ...mod,
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      el.dispatchEvent(event);
    });
    await act(() => {
      while (frames.length > 0) {
        for (const frame of frames.splice(0)) frame(0);
      }
    });
    return event;
  };

  const composerEl = screen.container.querySelector<HTMLElement>('[data-testid="composer"]')!;
  input.composerEditorRef.current = {
    focusAtEnd: () => composerEl.focus(),
  } as unknown as NonNullable<StashInput["composerEditorRef"]["current"]>;

  const dialogInput = screen.container.querySelector("input")!;
  dialogInput.focus();
  await expect.element(dialogInput).toHaveFocus();

  const restoreEvent = await dispatchModS(dialogInput);
  await expect.element(dialogInput).toHaveFocus();
  await vi.waitFor(() => {
    expect(restoreEvent.defaultPrevented).toBe(true);
    expect(promptRef.current).toBe("");
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Saved prompt",
    ]);
  });

  promptRef.current = "Draft in composer";
  const stashInDialogEvent = await dispatchModS(dialogInput);
  await expect.element(dialogInput).toHaveFocus();
  await vi.waitFor(() => {
    expect(stashInDialogEvent.defaultPrevented).toBe(true);
    expect(promptRef.current).toBe("Draft in composer");
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Saved prompt",
    ]);
  });

  await screen.rerender(
    <>
      <div data-testid="composer" tabIndex={-1} />
      <Harness input={input} />
      <div role="dialog" data-slot="sheet-popup" data-open="" />
    </>,
  );
  const sheetEvent = await dispatchModS(window);
  await vi.waitFor(() => {
    expect(sheetEvent.defaultPrevented).toBe(true);
    expect(promptRef.current).toBe("Draft in composer");
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Saved prompt",
    ]);
  });

  await screen.rerender(
    <>
      <div data-testid="composer" tabIndex={-1} />
      <Harness input={input} />
      <div role="dialog" data-slot="sidebar" data-mobile="true" data-open="" />
    </>,
  );
  const mobileSidebarEvent = await dispatchModS(window);
  await vi.waitFor(() => {
    expect(mobileSidebarEvent.defaultPrevented).toBe(true);
    expect(promptRef.current).toBe("Draft in composer");
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Saved prompt",
    ]);
  });

  await screen.rerender(
    <>
      <div data-testid="composer" tabIndex={-1} />
      <Harness input={input} />
      <div role="dialog" data-slot="dialog-popup" data-closed="" />
      <div role="dialog" data-slot="sidebar" data-mobile="true" data-closed="" />
      <div role="dialog" data-slot="sheet-popup" data-closed="">
        <div role="dialog" aria-label="Browser dialog" />
      </div>
      <div role="dialog" data-theme-editor-panel="" />
      <div role="dialog" aria-modal="false" />
    </>,
  );
  const menuPromise = showContextMenuFallback([{ id: "pin", label: "Pin" }]);
  const menuEl = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-context-menu="true"]');
    expect(el).not.toBeNull();
    expect(el?.contains(document.activeElement)).toBe(true);
    return el!;
  });
  const menuEvent = await dispatchModS(menuEl);
  await vi.waitFor(() => {
    expect(menuEvent.defaultPrevented).toBe(true);
    expect(promptRef.current).toBe("Draft in composer");
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Saved prompt",
    ]);
  });

  dismissContextMenu(false);
  await expect(menuPromise).resolves.toBeNull();
  await vi.waitFor(() => {
    expect(document.querySelector('[data-context-menu="true"]')).toBeNull();
  });
  const stashEvent = await dispatchModS(window);
  await vi.waitFor(() => {
    expect(stashEvent.defaultPrevented).toBe(true);
    expect(promptRef.current).toBe("");
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
      "Draft in composer",
      "Saved prompt",
    ]);
  });
});

it.each([false, true])("restores without a dead file chip (expired: %s)", async (expired) => {
  const target = DraftId.make("stash-restore-duplicate-file");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const environmentId = EnvironmentId.make("stash-env");
  const held = {
    type: "file" as const,
    id: "held-report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 4,
    file: expired ? null : new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
  };
  useComposerDraftStore.getState().addFiles(target, [held], { appendReference: true });
  usePromptStashStore.getState().stashEntry({
    id: "stash-with-duplicate-file",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: `Summarise ${formatInlineContextReference(
      fileContextReference({ ...held, id: "stashed-report", file: null }),
    )} please`,
    attachments: [],
    files: [
      {
        id: "stashed-report",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4,
        attachmentId: expired ? "expired-report" : "uploaded-report",
        environmentId,
      },
    ],
    droppedImageNames: [],
  });
  const promptRef = { current: useComposerDraftStore.getState().getComposerDraft(target)!.prompt };
  const input: StashInput = {
    ...queuedEditInput(target, promptRef),
    readAttachmentDraft: () => ({
      images: [],
      files: useComposerDraftStore.getState().getComposerDraft(target)!.files,
    }),
  };
  await using screen = await render(
    <ToastProvider timeout={0}>
      <RestoreHarness input={input} />
    </ToastProvider>,
  );

  await act(() => {
    screen.container.querySelector("button")!.click();
  });

  await vi.waitFor(() => {
    expect(usePromptStashStore.getState().entries).toEqual([]);
  });
  const draft = useComposerDraftStore.getState().getComposerDraft(target)!;
  const chipIds = collectInlineContextIds(draft.prompt);
  const fileIds = new Set(draft.files.map((file) => `file_${file.id}`));
  expect(chipIds.filter((id) => !fileIds.has(id))).toEqual([]);
});

it("keeps the stash entry when Mod+S is pressed on an image-only draft that is still compressing", async () => {
  const target = DraftId.make("stash-preparing-image-only");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const promptRef = { current: "saved" };
  await using _screen = await render(<Harness input={queuedEditInput(target, promptRef)} />);
  await act(pressStashShortcut);
  await vi.waitFor(() => {
    expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual(["saved"]);
  });
  expect(promptRef.current).toBe("");

  addPreparingComposerImages(target, [
    {
      id: "pasted",
      name: "shot.png",
      file: new File(["png"], "shot.png", { type: "image/png" }),
    },
  ]);
  using _preparing = {
    [Symbol.dispose]: () => removePreparingComposerImages(target, new Set(["pasted"])),
  };
  await act(pressStashShortcut);

  expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual(["saved"]);
  expect(promptRef.current).toBe("");
  expect(countPreparingComposerImages(target)).toBe(1);
});

it("restores the prompt without a broken image chip when the draft is at its attachment limit", async () => {
  const target = DraftId.make("stash-restore-overflow-image");
  const store = useComposerDraftStore.getState();
  using _draft = {
    [Symbol.dispose]: () => store.clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const image = {
    id: "stashed-screenshot",
    name: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: 68,
    dataUrl:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  };
  store.addImages(
    target,
    hydrateImagesFromPersisted(
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) => ({
        ...image,
        id: `held-image-${index}`,
        name: `held-image-${index}.png`,
      })),
    ),
  );
  usePromptStashStore.getState().stashEntry({
    id: "stash-with-overflow-image",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: `Review ${formatInlineContextReference({
      kind: "image",
      contextId: `image_${image.id}`,
      label: image.name,
    })} please`,
    attachments: [image],
    droppedImageNames: [],
  });
  const input: StashInput = {
    ...queuedEditInput(target, { current: "" }),
    readAttachmentDraft: () => store.getComposerDraft(target)!,
  };
  await using screen = await render(
    <ToastProvider timeout={0}>
      <RestoreHarness input={input} />
    </ToastProvider>,
  );

  await act(() => {
    screen.container.querySelector("button")!.click();
  });
  await vi.waitFor(() => {
    expect(usePromptStashStore.getState().entries).toEqual([]);
  });
  const draft = store.getComposerDraft(target)!;
  expect(draft.images).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
  expect(collectInlineContextIds(draft.prompt)).toEqual([]);
  expect(draft.prompt).toBe("Review please");
});

it("keeps a preparing image's slot when restoring a stashed image", async () => {
  const target = DraftId.make("stash-restore-preparing-image-slot");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const image = {
    id: "stashed-screenshot",
    name: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: 68,
    dataUrl:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  };
  store.addImages(
    target,
    hydrateImagesFromPersisted(
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) => ({
        ...image,
        id: `held-image-${index}`,
        name: `held-image-${index}.png`,
      })),
    ),
  );
  addPreparingComposerImages(target, [
    { id: "preparing", name: "preparing.png", file: new File(["png"], "preparing.png") },
  ]);
  using _preparing = {
    [Symbol.dispose]: () => removePreparingComposerImages(target, new Set(["preparing"])),
  };
  usePromptStashStore.getState().stashEntry({
    id: "stash-preparing-image-slot",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: `Review ${formatInlineContextReference({
      kind: "image",
      contextId: `image_${image.id}`,
      label: image.name,
    })} please`,
    attachments: [image],
    droppedImageNames: [],
  });
  const input = {
    ...queuedEditInput(target, { current: "" }),
    readAttachmentDraft: () => store.getComposerDraft(target)!,
  };
  await using screen = await render(
    <ToastProvider timeout={0}>
      <RestoreHarness input={input} />
    </ToastProvider>,
  );

  await act(() => screen.container.querySelector("button")!.click());
  await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toEqual([]));

  expect(store.getComposerDraft(target)!.images).toHaveLength(
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1,
  );
  expect(collectInlineContextIds(store.getComposerDraft(target)!.prompt)).toEqual([]);
  expect(countPreparingComposerImages(target)).toBe(1);
});

it("keeps a preparing image's slot when restoring a stashed file", async () => {
  const target = DraftId.make("stash-restore-preparing-file-slot");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const image = {
    id: "held-image",
    name: "held-image.png",
    mimeType: "image/png",
    sizeBytes: 68,
    dataUrl:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  };
  store.addImages(
    target,
    hydrateImagesFromPersisted(
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) => ({
        ...image,
        id: `held-image-${index}`,
        name: `held-image-${index}.png`,
      })),
    ),
  );
  addPreparingComposerImages(target, [
    { id: "preparing", name: "preparing.png", file: new File(["png"], "preparing.png") },
  ]);
  using _preparing = {
    [Symbol.dispose]: () => removePreparingComposerImages(target, new Set(["preparing"])),
  };
  const environmentId = EnvironmentId.make("stash-env");
  usePromptStashStore.getState().stashEntry({
    id: "stash-preparing-file-slot",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: `Review ${formatInlineContextReference({
      kind: "file",
      contextId: "file_stashed-report",
      label: "report.pdf",
    })} please`,
    attachments: [],
    files: [
      {
        id: "stashed-report",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4,
        attachmentId: "uploaded-report",
        environmentId,
      },
    ],
    droppedImageNames: [],
  });
  const input = {
    ...queuedEditInput(target, { current: "" }),
    readAttachmentDraft: () => store.getComposerDraft(target)!,
  };
  await using screen = await render(
    <ToastProvider timeout={0}>
      <RestoreHarness input={input} />
    </ToastProvider>,
  );

  await act(() => screen.container.querySelector("button")!.click());
  await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toEqual([]));

  expect(store.getComposerDraft(target)!.files).toEqual([]);
  expect(collectInlineContextIds(store.getComposerDraft(target)!.prompt)).toEqual([]);
  expect(countPreparingComposerImages(target)).toBe(1);
});

it("restores unique stashed images after duplicate images at the attachment limit", async () => {
  const target = DraftId.make("stash-restore-unique-image-at-limit");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const image = {
    id: "stashed-screenshot",
    name: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: 68,
    dataUrl:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  };
  const heldCount = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 2;
  store.addImages(
    target,
    hydrateImagesFromPersisted(
      Array.from({ length: heldCount }, (_, index) => ({
        ...image,
        id: `held-image-${index}`,
        name: `held-image-${index}.png`,
      })),
    ),
  );
  const images = [
    image,
    { ...image, id: "duplicate-screenshot" },
    { ...image, id: "another-screenshot", name: "another.png" },
  ];
  usePromptStashStore.getState().stashEntry({
    id: "stash-unique-image-at-limit",
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: `Review ${images
      .map((attachment) =>
        formatInlineContextReference({
          kind: "image",
          contextId: `image_${attachment.id}`,
          label: attachment.name,
        }),
      )
      .join(" ")} please`,
    attachments: images,
    droppedImageNames: [],
  });
  const input = {
    ...queuedEditInput(target, { current: "" }),
    readAttachmentDraft: () => store.getComposerDraft(target)!,
  };
  await using screen = await render(
    <ToastProvider timeout={0}>
      <RestoreHarness input={input} />
    </ToastProvider>,
  );

  await act(() => screen.container.querySelector("button")!.click());
  await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toEqual([]));

  expect(
    store
      .getComposerDraft(target)!
      .images.slice(heldCount)
      .map(({ id }) => id),
  ).toEqual(["stashed-screenshot", "another-screenshot"]);
  expect(collectInlineContextIds(store.getComposerDraft(target)!.prompt)).toEqual([
    "image_stashed-screenshot",
    "image_another-screenshot",
  ]);
});

it("leaves a stash entry in place until its pending images are saved", async () => {
  const target = DraftId.make("stash-pending-image-restore");
  const store = useComposerDraftStore.getState();
  using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const image = {
    id: "stashed-screenshot",
    name: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: 68,
    dataUrl:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  };
  const entryId = "stash-image-still-saving";
  usePromptStashStore.getState().stashEntry({
    id: entryId,
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: "Look at the screenshot",
    attachments: [],
    droppedImageNames: [],
    pendingImageCount: 1,
  });
  const promptRef = { current: "" };
  await using screen = await render(
    <ToastProvider timeout={0}>
      <RestoreHarness input={queuedEditInput(target, promptRef)} />
    </ToastProvider>,
  );

  await act(() => screen.container.querySelector("button")!.click());
  expect(usePromptStashStore.getState().entries.map(({ id }) => id)).toEqual([entryId]);
  expect(promptRef.current).toBe("");
  await expect
    .element(page.getByText("Restore this prompt once its images are saved."))
    .toBeVisible();

  usePromptStashStore.getState().finalizeEntryImages(entryId, {
    sourceImageIds: [image.id],
    attachments: [image],
    droppedImageNames: [],
    unreadableImageNames: [],
  });
  await act(() => screen.container.querySelector("button")!.click());
  await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toEqual([]));
  expect(promptRef.current).toBe("Look at the screenshot");
  expect(store.getComposerDraft(target)?.images.map(({ id }) => id)).toEqual([image.id]);
});

it("keeps a stashed thread mention from an unlinked environment in the stash", async () => {
  const target = DraftId.make("stash-restore-foreign-thread");
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(target),
  };
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  const foreignThread = {
    version: 1 as const,
    kind: "thread" as const,
    contextId: toKindScopedComposerContextId("thread", "foreign"),
    label: "Foreign thread",
    title: "Foreign thread",
    environmentId: EnvironmentId.make("other-env"),
    threadId: ThreadId.make("foreign-thread"),
  };
  const promptRef = { current: "Compare with the other thread" };
  const importContextRecords = vi.fn(() => new Map());
  await using screen = await render(
    <ToastProvider timeout={0}>
      <RestoreHarness
        input={{
          ...queuedEditInput(target, promptRef),
          composerThreadContexts: [foreignThread],
          importContextRecords,
        }}
      />
    </ToastProvider>,
  );

  await act(pressStashShortcut);
  await vi.waitFor(() => expect(promptRef.current).toBe(""));

  await act(() => {
    screen.container.querySelector("button")!.click();
  });

  await vi.waitFor(() => {
    expect(document.body.textContent).toContain(
      "Stashed thread mentions belong to another environment",
    );
  });
  expect(usePromptStashStore.getState().entries.map((stashed) => stashed.prompt)).toEqual([
    "Compare with the other thread",
  ]);
  expect(promptRef.current).toBe("");
  expect(importContextRecords).not.toHaveBeenCalled();
});
