import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { useRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import type { ChatMessage } from "../../types";
import { ChatComposer, type ChatComposerHandle, type ChatComposerProps } from "./ChatComposer";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const CREATED_AT = "2026-12-02T00:00:00.000Z";

function promptMessage(id: string, text: string): ChatMessage {
  return {
    id: MessageId.make(id),
    role: "user",
    text,
    runId: null,
    inputIntent: "turn_start",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    streaming: false,
  };
}

type HistoryStore = {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly earlier: { readonly cursor: string; readonly load: () => Promise<void> } | null;
};

function PromptHistoryFixture({ store }: { readonly store: { current: HistoryStore } }) {
  const promptRef = useRef("");
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const composerImagesRef = useRef<
    ComponentProps<typeof ChatComposer>["composerImagesRef"]["current"]
  >([]);
  const composerFilesRef = useRef<
    ComponentProps<typeof ChatComposer>["composerFilesRef"]["current"]
  >([]);
  const composerTerminalContextsRef = useRef<
    ComponentProps<typeof ChatComposer>["composerTerminalContextsRef"]["current"]
  >([]);
  const readPromptHistory: ChatComposerProps["readPromptHistory"] = () => ({
    entries: store.current.messages.flatMap((message) =>
      message.role === "user"
        ? [
            {
              id: message.id,
              prompt: message.text,
              mentions: { threadContexts: [], environmentContexts: [] },
            },
          ]
        : [],
    ),
    earlier: store.current.earlier,
  });
  return (
    <ChatComposer
      composerDraftTarget={threadRef}
      environmentId={threadRef.environmentId}
      canOperateThread
      attachmentUploadsCapabilityKnown={false}
      supportsAttachmentUploads={false}
      supportsQuestionAttachments={false}
      maxFileAttachmentBytes={null}
      indirectUploadRoute={null}
      routeKind="server"
      routeThreadRef={threadRef}
      draftId={null}
      multipleModelSelections={null}
      supportsMultipleModels={false}
      onMultipleModelSelectionsChange={() => {}}
      activeThreadId={threadRef.threadId}
      activeThread={undefined}
      activeThreadShell={null}
      readPromptHistory={readPromptHistory}
      forceExpandedOnMobile={false}
      projectSelectionRequired={false}
      phase="ready"
      canInterrupt={false}
      isSendBusy={false}
      canResume={false}
      sendDisabledReason={null}
      isPreparingWorktree={false}
      isCompacting={false}
      canSteer={false}
      bannerItems={[]}
      resumeCompactionTokens={null}
      keepFullHistory={false}
      onToggleKeepFullHistory={() => {}}
      environmentUnavailable={null}
      activePendingApproval={null}
      pendingApprovals={[]}
      onHeldRequestIdsChange={() => {}}
      pendingUserInputs={[]}
      activePendingProgress={null}
      activePendingResolvedAnswers={null}
      activePendingIsResponding={false}
      activePendingDraftAnswers={{}}
      activePendingQuestionIndex={0}
      respondingRequestIds={[]}
      showPlanFollowUpPrompt={false}
      activeProposedPlan={null}
      threadSyncPhase={null}
      runtimeMode="full-access"
      interactionMode="default"
      lockedProvider={null}
      providerStatuses={[]}
      providerCatalogKnown={false}
      activeProjectDefaultModelSelection={null}
      activeThreadModelSelection={null}
      activeProjectId={null}
      activeContextWindow={null}
      compactThreadUnavailable={false}
      compactDisabled={false}
      compactDisabledReason={null}
      resolvedTheme="dark"
      settings={DEFAULT_UNIFIED_SETTINGS}
      keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
      terminalOpen={false}
      gitCwd={null}
      pullRequestProjectId={null}
      pullRequestRepository={null}
      threadPullRequests={undefined}
      onComposerOverlayHeightChange={() => {}}
      permissionsShownInStrip={false}
      promptRef={promptRef}
      composerImagesRef={composerImagesRef}
      composerFilesRef={composerFilesRef}
      composerTerminalContextsRef={composerTerminalContextsRef}
      composerRef={composerRef}
      onPageScrollKeyDown={() => false}
      onPageScrollKeyUp={() => {}}
      onPageScrollRelease={() => {}}
      editingQueuedAttachments={null}
      onRemoveEditingQueuedAttachment={() => {}}
      onCompactContext={() => {}}
      onSend={() => {}}
      onResume={() => {}}
      onInterrupt={() => {}}
      onImplementPlanInNewThread={() => {}}
      onSelectActivePendingUserInputOption={() => true}
      onAdvanceActivePendingUserInput={() => {}}
      onDismissActivePendingUserInput={() => {}}
      onPreviousActivePendingUserInputQuestion={() => {}}
      onChangeActivePendingUserInputCustomAnswer={() => {}}
      onProviderModelSelect={() => {}}
      onOpenProviderSetup={() => {}}
      getModelDisabledReason={() => null}
      toggleInteractionMode={() => {}}
      handleRuntimeModeChange={() => {}}
      handleInteractionModeChange={() => {}}
      focusComposer={() => {}}
      scheduleComposerFocus={() => {}}
      setThreadError={() => {}}
      onExpandImage={() => {}}
      onFileOpen={() => {}}
    />
  );
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("recalls older prompts from ArrowUp and pages earlier history at the loaded edge", async () => {
  const page = deferred();
  const store: { current: HistoryStore } = {
    current: {
      messages: [promptMessage("p3", "Prompt 3"), promptMessage("p4", "Prompt 4")],
      earlier: null,
    },
  };
  const load = vi.fn(async () => {
    await page.promise;
    store.current = {
      messages: [
        promptMessage("p1", "Prompt 1"),
        promptMessage("p2", "Prompt 2"),
        ...store.current.messages,
      ],
      earlier: null,
    };
  });
  store.current = { ...store.current, earlier: { cursor: "before-p3", load } };
  await using screen = await render(<PromptHistoryFixture store={store} />);
  const editor = screen.getByTestId("composer-editor").element();
  await act(async () => {
    editor.focus();
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(editor));

  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => editor.textContent).toBe("Prompt 4");
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => editor.textContent).toBe("Prompt 3");

  // The loaded edge: ArrowUp asks for the page before it and keeps the current prompt until it lands.
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => load.mock.calls.length).toBe(1);
  expect(editor.textContent).toBe("Prompt 3");
  await act(async () => {
    page.resolve();
  });
  await expect.poll(() => editor.textContent).toBe("Prompt 2");
  expect(load.mock.calls.length).toBe(1);

  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => editor.textContent).toBe("Prompt 3");
});
