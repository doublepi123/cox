import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ChatComposerHandle } from "./ChatComposer";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ChatAttachmentId,
  ComposerContextId,
  type ComposerContextRecord,
  type ThreadContextRecord,
  MessageId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useImperativeHandle, useLayoutEffect, useRef, type RefObject } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { toastManager } from "../ui/toast";

import { act, render } from "../../../test/render";
import { getPendingKeys, setPendingKeys, stagePastedKeys } from "./pendingKeys";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  composerTargetKey,
  queuedRunEditDraftId,
  useComposerDraftStore,
  useComposerThreadDraft,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { deriveComposerSendState } from "../ChatView.logic";
import {
  environmentContextRecord,
  terminalContextRecord,
  terminalContextReference,
  environmentContextReference,
  threadContextReference,
} from "../../lib/composerContextRecords";
import { formatInlineContextReference } from "../../lib/composerContextReferences";
import { makeThreadFixture } from "../../test-fixtures";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { useQueuedRunEdit } from "./useQueuedRunEdit";
import { useLocalDispatchState } from "./useLocalDispatchState";

interface RunStatus {
  readonly id: RunId;
  readonly status: string;
  readonly activeAttemptId?: string;
  readonly userMessageId?: MessageId;
}

const mocks = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    editQueuedRun: vi.fn<(value: unknown) => Promise<{ readonly _tag: "Success" | "Failure" }>>(),
    promoteQueuedRun: vi.fn<(value: unknown) => Promise<{ readonly _tag: "Success" }>>(),
    promoteCommand: {},
    cancelQueuedRun: vi.fn<(value: unknown) => Promise<{ readonly _tag: "Success" | "Failure" }>>(),
    cancelCommand: {},
    // The projection's runs per thread, written by each test to stand in for the server.
    threadRuns: Atom.family((_key: string) =>
      Atom.make<ReadonlyArray<RunStatus> | null>(null).pipe(Atom.keepAlive),
    ),
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === mocks.promoteCommand
      ? mocks.promoteQueuedRun
      : command === mocks.cancelCommand
        ? mocks.cancelQueuedRun
        : mocks.editQueuedRun,
}));

vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentIdentificationMode: () => "none",
}));

const runsKey = (ref: ScopedThreadRef) => `${ref.environmentId}:${ref.threadId}`;

vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const key = (ref: ScopedThreadRef) => `${ref.environmentId}:${ref.threadId}`;
  return {
    threadEnvironment: {
      snapshotAtom: () => Atom.make(null),
      editQueuedRun: {},
      promoteQueuedRun: mocks.promoteCommand,
      cancelQueuedRun: mocks.cancelCommand,
    },
    environmentThreadDetails: {
      statusAtom: () => Atom.make("ready"),
      quietThreadAtom: (ref: ScopedThreadRef) =>
        Atom.make((get) => {
          const runs = get(mocks.threadRuns(key(ref)));
          return runs === null
            ? null
            : {
                projection: {
                  thread: { id: ref.threadId, activeProviderThreadId: null },
                  runs,
                  messages: [],
                  providerThreads: [],
                  providerSessions: [
                    {
                      id: "session",
                      status: "running",
                      capabilities: { turns: { supportsActiveSteering: true } },
                    },
                  ],
                  providerTurns: runs.flatMap((run) =>
                    run.activeAttemptId
                      ? [{ runAttemptId: run.activeAttemptId, status: "running" }]
                      : [],
                  ),
                },
              };
        }),
    },
    environmentThreadShells: {
      threadShellAtom: () => Atom.make(null),
    },
  };
});

const ENV = EnvironmentId.make("env-1");
const THREAD_A: ScopedThreadRef = { environmentId: ENV, threadId: ThreadId.make("thread-a") };
const THREAD_B: ScopedThreadRef = { environmentId: ENV, threadId: ThreadId.make("thread-b") };
const THREAD_C: ScopedThreadRef = { environmentId: ENV, threadId: ThreadId.make("thread-c") };
const THREAD_D: ScopedThreadRef = { environmentId: ENV, threadId: ThreadId.make("thread-d") };
const RUN = RunId.make("run-1");
const MODEL = { instanceId: ProviderInstanceId.make("codex"), model: "original-model" };

function threadContextRecord(ref: ScopedThreadRef, title: string): ThreadContextRecord {
  return {
    version: 1,
    kind: "thread",
    contextId: ComposerContextId.make(`thread_${ref.threadId}`),
    label: title,
    ...ref,
    title,
  };
}

type HookResult = ReturnType<typeof useQueuedRunEdit>;

type FixtureMessage = Pick<ThreadStructure["messages"][number], "id" | "text" | "context">;

function projection(runs: ReadonlyArray<RunStatus>, messages: ReadonlyArray<FixtureMessage>) {
  return {
    runs: runs.map((run) => ({ ...run, modelSelection: MODEL })),
    messages,
    runtimeRequests: [],
    turnItems: [],
  } as unknown as ThreadStructure;
}

function setRuns(ref: ScopedThreadRef, status: string) {
  appAtomRegistry.set(mocks.threadRuns(runsKey(ref)), [
    { id: RUN, status, userMessageId: MessageId.make("message-1") },
  ]);
}

interface ComposerRefs {
  readonly promptRef: RefObject<string>;
  readonly composerRef: Parameters<typeof useQueuedRunEdit>[0]["composerRef"];
}

function Harness(props: {
  readonly threadRef: ScopedThreadRef;
  readonly runStatus: string;
  readonly hookRef: RefObject<HookResult | null>;
  readonly composer?: ComposerRefs | undefined;
  readonly localSendBusy?: boolean;
  readonly messages?: ReadonlyArray<FixtureMessage> | undefined;
}) {
  const threadKey = scopedThreadKey(props.threadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(threadKey);
  useLayoutEffect(() => {
    currentRouteThreadKeyRef.current = threadKey;
    return () => {
      currentRouteThreadKeyRef.current = null;
    };
  }, [threadKey]);
  const result = useQueuedRunEdit({
    environmentId: ENV,
    routeThreadRef: props.threadRef,
    currentRouteThreadKeyRef,
    threadDraftTarget: props.threadRef,
    activeThreadId: props.threadRef.threadId,
    serverProjection: projection(
      [{ id: RUN, status: props.runStatus, userMessageId: MessageId.make("message-1") }],
      props.messages ?? [],
    ),
    promptRef: props.composer?.promptRef ?? { current: "" },
    composerRef: props.composer?.composerRef ?? { current: null },
  });
  useImperativeHandle(props.hookRef, () => result);
  const draft = useComposerThreadDraft(result.draftTarget);
  const sendState = deriveComposerSendState({
    prompt: draft.prompt,
    imageCount: draft.images.length + draft.files.length,
    existingAttachmentCount: result.editingAttachments?.length ?? 0,
    terminalContexts: draft.terminalContexts,
  });
  return result.isEditing ? (
    <ComposerPrimaryActions
      compact={false}
      canOperateThread
      pendingAction={null}
      isRunning={false}
      canInterrupt={false}
      showPlanFollowUpPrompt={false}
      promptHasText={draft.prompt.trim().length > 0}
      isSendBusy={result.isSaving || (props.localSendBusy ?? false)}
      sendDisabledReason={null}
      isEnvironmentUnavailable={false}
      isPreparingWorktree={false}
      hasSendableContent={sendState.hasSendableContent}
      isEditingQueuedMessage
      onSubmitMessage={() => void result.saveEdit(savedContent(draft.prompt), () => {})}
      onPreviousPendingQuestion={() => {}}
      onInterrupt={() => {}}
      onImplementPlanInNewThread={() => {}}
    />
  ) : null;
}

function view(
  threadRef: ScopedThreadRef,
  runStatus: string,
  hook: { current: HookResult | null },
  messages?: ReadonlyArray<FixtureMessage>,
  composer?: ComposerRefs,
) {
  return (
    <AppAtomRegistryProvider>
      <Harness
        threadRef={threadRef}
        runStatus={runStatus}
        hookRef={hook}
        messages={messages}
        composer={composer}
      />
    </AppAtomRegistryProvider>
  );
}

function setup() {
  mocks.editQueuedRun.mockReset();
  mocks.promoteQueuedRun.mockReset();
  mocks.cancelQueuedRun.mockReset();
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  setRuns(THREAD_A, "queued");
  setRuns(THREAD_B, "queued");
  setRuns(THREAD_C, "queued");
  setRuns(THREAD_D, "running");
  return { hook: { current: null as HookResult | null } };
}

function requireHook(hook: { current: HookResult | null }): HookResult {
  if (hook.current === null) throw new Error("hook did not render");
  return hook.current;
}

async function beginChangedEdit(hook: { current: HookResult | null }) {
  await act(() =>
    requireHook(hook).beginEdit({
      runId: RUN,
      messageId: MessageId.make("message-1"),
      text: "original",
      attachments: [],
    }),
  );
  await act(() =>
    useComposerDraftStore.getState().setPrompt(requireHook(hook).draftTarget, "changed"),
  );
}

it("saves a model choice only to the queued edit", async () => {
  const { hook } = setup();
  mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
  await using _screen = await render(view(THREAD_A, "queued", hook));
  await beginChangedEdit(hook);
  const { draftTarget } = requireHook(hook);
  const draftStore = useComposerDraftStore.getState();
  expect(
    draftStore.getComposerDraft(draftTarget)?.modelSelectionByProvider[MODEL.instanceId],
  ).toEqual(MODEL);
  const modelSelection = { ...MODEL, model: "edited-model" };
  await act(() =>
    draftStore.setModelSelection(draftTarget, modelSelection, {
      explicit: true,
      replaceOptions: true,
    }),
  );
  await act(() =>
    requireHook(hook).saveEdit({ ...savedContent("changed"), modelSelection }, () => {}),
  );
  expect(mocks.editQueuedRun).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({ runId: RUN, modelSelection }),
    }),
  );
  expect(useComposerDraftStore.getState().getComposerDraft(THREAD_A)).toBeNull();
  expect(useComposerDraftStore.getState().getComposerDraft(draftTarget)).toBeNull();
});

const savedContent = (prompt: string) => ({
  modelSelection: MODEL,
  prompt,
  images: [],
  files: [],
  terminalContexts: [],
  reviewComments: [],
  previewAnnotations: [],
  threadContexts: [],
  environmentContexts: [],
});

const promptOf = (ref: ComposerThreadTarget) =>
  useComposerDraftStore.getState().getComposerDraft(ref)?.prompt ?? "";

describe("useQueuedRunEdit", () => {
  it.each(["running", "cancelled", "local cancel"])(
    "keeps keys without restoring the queued text on %s",
    async (exit) => {
      const { hook } = setup();
      const owner = composerTargetKey(THREAD_A);
      onTestFinished(() => setPendingKeys(owner, []));
      const fake = `ghp_${"aB12".repeat(9)}`;
      const existing = `ghp_${"bC23".repeat(9)}`;
      const prompt = exit === "running" ? "" : "Separate draft GITHUB_TOKEN (secretRef: fake)";
      if (prompt) {
        useComposerDraftStore.getState().setPrompt(THREAD_A, prompt);
        stagePastedKeys(owner, existing, prompt);
      }
      await using screen = await render(view(THREAD_A, "queued", hook));
      using toast = vi.spyOn(toastManager, "add");
      await act(() =>
        requireHook(hook).beginEdit({
          runId: RUN,
          messageId: MessageId.make("message-1"),
          text: "original",
          attachments: [],
        }),
      );
      const edit = composerTargetKey(requireHook(hook).draftTarget);
      expect(stagePastedKeys(edit, fake, "original")).toBe("");
      if (exit === "local cancel") {
        await act(() => requireHook(hook).cancelEdit());
      } else {
        await screen.rerender(view(THREAD_B, "queued", hook));
        await act(() => setRuns(THREAD_A, exit));
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "info",
            description: "Your unsaved edit was kept in the composer.",
          }),
        );
      }
      expect(getPendingKeys(edit)).toEqual([]);
      expect(getPendingKeys(composerTargetKey(THREAD_B))).toEqual([]);
      expect(promptOf(THREAD_A)).toBe(prompt);
      expect(getPendingKeys(owner)).toEqual(
        prompt
          ? [
              { name: "GITHUB_TOKEN_2", source: { value: existing } },
              { name: "GITHUB_TOKEN_3", source: { value: fake } },
            ]
          : [{ name: "GITHUB_TOKEN", source: { value: fake } }],
      );
      window.dispatchEvent(new Event("beforeunload"));
      const persisted = localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
      if (prompt) expect(persisted).toContain("Separate draft");
      expect(persisted ?? "").not.toContain(fake);
      expect(persisted ?? "").not.toContain(existing);
    },
  );

  it.each([
    {
      thread: THREAD_C,
      runStatus: "queued",
      editingRunId: RUN,
      editPrompt: "changed",
      threadPrompt: "",
    },
    {
      thread: THREAD_D,
      runStatus: "running",
      editingRunId: null,
      editPrompt: "",
      threadPrompt: "changed",
    },
  ])(
    "after a reload, an edit draft whose run is $runStatus is not lost",
    async ({ thread, runStatus, ...expected }) => {
      const { hook } = setup();
      const editTarget = queuedRunEditDraftId(thread, RUN);
      useComposerDraftStore.getState().setPrompt(editTarget, "changed");
      const message = { id: MessageId.make("message-1"), text: "original", attachments: [] };
      await using _screen = await render(view(thread, runStatus, hook, [message]));

      expect(requireHook(hook).editingRunId).toBe(expected.editingRunId);
      expect(promptOf(editTarget)).toBe(expected.editPrompt);
      expect(promptOf(thread)).toBe(expected.threadPrompt);
    },
  );

  it("reopens a message ending in a skill with the space that keeps it a chip", async () => {
    const { hook } = setup();
    await using _screen = await render(view(THREAD_A, "queued", hook));
    using toast = vi.spyOn(toastManager, "add");
    await act(() =>
      requireHook(hook).beginEdit({
        runId: RUN,
        messageId: MessageId.make("message-1"),
        text: "polish it $ui-taste",
        attachments: [],
      }),
    );
    expect(
      useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget)?.prompt,
    ).toBe("polish it $ui-taste ");
    await act(() => setRuns(THREAD_A, "running"));
    expect(toast).not.toHaveBeenCalled();
  });

  it("clears the prompt and resets the cursor after a successful queued edit", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    const resetCursorState = vi.fn();
    const composer: ComposerRefs = {
      promptRef: { current: "changed" },
      composerRef: {
        current: { focusAtEnd: vi.fn(), resetCursorState } as unknown as ChatComposerHandle,
      },
    };
    await using _screen = await render(view(THREAD_A, "queued", hook, [], composer));
    await beginChangedEdit(hook);
    const setThreadError = vi.fn();
    await act(() => requireHook(hook).saveEdit(savedContent("changed"), setThreadError));
    expect(setThreadError).toHaveBeenCalledExactlyOnceWith(THREAD_A.threadId, null);
    expect(resetCursorState).toHaveBeenCalledOnce();
    expect(composer.promptRef.current).toBe("");
  });

  it("enables a queued edit when a send behind compaction is acknowledged", async () => {
    const { hook } = setup();
    const oldMessage = MessageId.make("before-send");
    const queuedMessage = MessageId.make("queued-send");
    const thread = makeThreadFixture({ id: THREAD_A.threadId, environmentId: ENV });
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });

    function ConnectingEdit(props: {
      readonly status: "starting" | "queued";
      readonly latestMessageId: MessageId;
    }) {
      const dispatch = useLocalDispatchState({
        environmentId: ENV,
        threadKey: scopedThreadKey(THREAD_A),
        activeThread: {
          ...thread,
          runtime: {
            providerName: "codex",
            providerInstanceId: ProviderInstanceId.make("codex"),
            status: props.status,
            activeRunId: null,
            lastError: null,
            updatedAt: thread.updatedAt,
          },
        },
        activeLatestRun: thread.latestRun,
        latestUserMessageId: props.latestMessageId,
        phase: "connecting",
        activePendingApproval: null,
        activePendingUserInput: null,
        threadError: null,
      });

      return (
        <AppAtomRegistryProvider>
          <button type="button" onClick={() => dispatch.beginLocalDispatch()}>
            Compact and send
          </button>
          <Harness
            threadRef={THREAD_A}
            runStatus="queued"
            hookRef={hook}
            localSendBusy={dispatch.isSendBusy}
          />
        </AppAtomRegistryProvider>
      );
    }

    await using screen = await render(
      <ConnectingEdit status="starting" latestMessageId={oldMessage} />,
    );
    await beginChangedEdit(hook);
    await screen.getByRole("button", { name: "Compact and send" }).click();
    const updating = screen.getByRole("button", { name: "Updating queued message" });
    await expect.element(updating).toBeDisabled();
    await screen.rerender(<ConnectingEdit status="queued" latestMessageId={oldMessage} />);
    await expect.element(updating).toBeDisabled();
    await screen.rerender(<ConnectingEdit status="queued" latestMessageId={queuedMessage} />);
    const update = screen.getByRole("button", { name: "Update queued message" });
    await expect.element(update).toBeEnabled();
    await update.click();
    await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());
    expect(mocks.editQueuedRun).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ runId: RUN, text: "changed" }) }),
    );
  });
  it.each(["", "Ultrathink:\n"])(
    "opens attachment-only edits without the placeholder and preserves effort on save (%j)",
    async (prefix) => {
      const { hook } = setup();
      mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
      await using screen = await render(view(THREAD_A, "queued", hook));
      using toast = vi.spyOn(toastManager, "add");
      const attachments = [
        {
          type: "image" as const,
          id: ChatAttachmentId.make("kept"),
          name: "kept.png",
          mimeType: "image/png",
          sizeBytes: 10,
        },
      ];
      const request = {
        runId: RUN,
        messageId: MessageId.make("message-1"),
        text: prefix + ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        attachments,
      };
      await act(() => requireHook(hook).beginEdit(request));
      expect(
        useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget)?.prompt ??
          "",
      ).toBe(prefix.trimEnd());
      expect(requireHook(hook).editingAttachments?.map(({ attachment }) => attachment)).toEqual(
        attachments,
      );
      await act(() =>
        useComposerDraftStore
          .getState()
          .setRuntimeMode(requireHook(hook).draftTarget, "full-access"),
      );
      await act(() => setRuns(THREAD_A, "running"));
      expect(toast).not.toHaveBeenCalled();
      expect(requireHook(hook).isEditing).toBe(false);
      await act(() => setRuns(THREAD_A, "queued"));
      await act(() => requireHook(hook).beginEdit(request));
      const update = screen.getByRole("button", { name: "Update queued message" });
      await expect.element(update).toBeEnabled();
      await update.click();
      await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());
      expect(mocks.editQueuedRun).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            text: prefix + ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
            edit: expect.objectContaining({ attachments }),
          }),
        }),
      );
    },
  );

  it.each([
    { dispatchMode: "steer", submissionIntent: "alternate", steers: true },
    { dispatchMode: "steer", submissionIntent: "foreground", steers: false },
    { dispatchMode: "queue", submissionIntent: "alternate", steers: false },
  ] as const)(
    "a saved edit sent as $submissionIntent/$dispatchMode steers: $steers",
    async (submission) => {
      const { hook } = setup();
      mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
      mocks.promoteQueuedRun.mockResolvedValue({ _tag: "Success" });
      const activeRun = RunId.make("run-active");
      appAtomRegistry.set(mocks.threadRuns(runsKey(THREAD_A)), [
        { id: activeRun, status: "running", activeAttemptId: "attempt-1" },
        { id: RUN, status: "queued" },
      ]);
      await using _screen = await render(view(THREAD_A, "queued", hook));
      await beginChangedEdit(hook);
      await act(() =>
        requireHook(hook).saveEdit(
          savedContent("changed"),
          () => {},
          submission.submissionIntent === "alternate" && submission.dispatchMode === "steer",
        ),
      );
      expect(mocks.editQueuedRun).toHaveBeenCalledOnce();
      if (!submission.steers) {
        expect(mocks.promoteQueuedRun).not.toHaveBeenCalled();
        return;
      }
      expect(mocks.promoteQueuedRun).toHaveBeenCalledExactlyOnceWith({
        environmentId: ENV,
        input: { threadId: THREAD_A.threadId, queuedRunId: RUN, targetRunId: activeRun },
      });
      expect(mocks.editQueuedRun.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.promoteQueuedRun.mock.invocationCallOrder[0]!,
      );
    },
  );

  it("ends the edit and removes the queued message once it moved to the stash", async () => {
    const { hook } = setup();
    mocks.cancelQueuedRun.mockResolvedValue({ _tag: "Success" });
    const composer: ComposerRefs = {
      promptRef: { current: "changed" },
      composerRef: { current: null },
    };
    await using _screen = await render(view(THREAD_A, "queued", hook, [], composer));
    await beginChangedEdit(hook);
    const editTarget = requireHook(hook).draftTarget;

    const move = { unstash: vi.fn(), clearComposer: vi.fn() };
    await act(async () => {
      expect(await requireHook(hook).removeEditedRun(move)).toBe(true);
    });
    expect(move.unstash).not.toHaveBeenCalled();
    expect(move.clearComposer).toHaveBeenCalledOnce();

    expect(requireHook(hook).isEditing).toBe(false);
    expect(useComposerDraftStore.getState().getComposerDraft(editTarget)).toBeNull();
    expect(mocks.cancelQueuedRun).toHaveBeenCalledExactlyOnceWith({
      environmentId: THREAD_A.environmentId,
      input: { threadId: THREAD_A.threadId, runId: RUN },
    });
  });

  it("keeps the edit open and rolls back the stash when cancellation is refused", async () => {
    const { hook } = setup();
    let rejectCancel: (() => void) | undefined;
    mocks.cancelQueuedRun.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          rejectCancel = () => resolve({ _tag: "Failure" });
        }),
    );
    await using _screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);
    const target = requireHook(hook).draftTarget;
    const move = { unstash: vi.fn(), clearComposer: vi.fn() };
    let removal: Promise<boolean> | undefined;
    await act(() => {
      removal = requireHook(hook).removeEditedRun(move);
    });
    expect(requireHook(hook).isEditing).toBe(true);
    expect(rejectCancel).toBeDefined();
    await act(() => rejectCancel?.());
    expect(await removal).toBe(false);
    expect(move.unstash).toHaveBeenCalledOnce();
    expect(move.clearComposer).not.toHaveBeenCalled();
    expect(requireHook(hook).isEditing).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(target)?.prompt).toBe("changed");
  });

  it("hydrates a queued terminal chip and drops its context when removed", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    const draft = {
      id: "terminal-1",
      threadId: THREAD_A.threadId,
      createdAt: "2026-01-01T00:00:00.000Z",
      terminalId: "term-1",
      terminalLabel: "Terminal 1",
      lineStart: 1,
      lineEnd: 2,
      text: "npm test",
    };
    const messageId = MessageId.make("terminal-edit");
    const text = `see ${formatInlineContextReference(terminalContextReference(draft))}`;
    const records = [terminalContextRecord(draft)];
    await using _screen = await render(
      view(THREAD_A, "queued", hook, [{ id: messageId, text, context: { version: 1, records } }]),
    );
    await act(() => requireHook(hook).beginEdit({ runId: RUN, messageId, text, attachments: [] }));
    const restored = useComposerDraftStore
      .getState()
      .getComposerDraft(requireHook(hook).draftTarget);
    expect(restored?.terminalContexts).toMatchObject([{ id: draft.id, text: draft.text }]);
    await act(() => requireHook(hook).saveEdit(savedContent("edited"), vi.fn()));
    expect(mocks.editQueuedRun.mock.calls[0]?.[0]).toMatchObject({
      input: { edit: { context: { records: [] } } },
    });
  });

  it("lets an edit move to the stash only when the stash can hold all of the message", async () => {
    const { hook } = setup();
    const thread = threadContextRecord(THREAD_B, "Kept in the draft");
    const terminalDraft = {
      id: "terminal-1",
      threadId: THREAD_A.threadId,
      createdAt: "2026-01-01T00:00:00.000Z",
      terminalId: "term-1",
      terminalLabel: "Terminal 1",
      lineStart: 1,
      lineEnd: 2,
      text: "npm test",
    };
    const terminal = terminalContextRecord(terminalDraft);
    const threadOnly = MessageId.make("message-thread");
    const withTerminal = MessageId.make("message-terminal");
    const threadText = `see ${formatInlineContextReference(threadContextReference(thread))}`;
    // A save keeps a terminal record even after its chip left the text; the stash cannot.
    const terminalText = "see the output";
    const messages = [
      { id: threadOnly, text: threadText, context: { version: 1 as const, records: [thread] } },
      {
        id: withTerminal,
        text: terminalText,
        context: { version: 1 as const, records: [terminal] },
      },
    ];
    await using _screen = await render(view(THREAD_A, "queued", hook, messages));

    await act(() =>
      requireHook(hook).beginEdit({
        runId: RUN,
        messageId: threadOnly,
        text: threadText,
        attachments: [],
      }),
    );
    expect(requireHook(hook).canMoveEditToStash).toBe(true);

    await act(() =>
      requireHook(hook).beginEdit({
        runId: RUN,
        messageId: withTerminal,
        text: terminalText,
        attachments: [],
      }),
    );
    expect(requireHook(hook).canMoveEditToStash).toBe(false);
  });

  it("saves an effort-only prompt without claiming removed attachments remain", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    await using screen = await render(view(THREAD_A, "queued", hook));
    await act(() =>
      requireHook(hook).beginEdit({
        runId: RUN,
        messageId: MessageId.make("message-1"),
        text: `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`,
        attachments: [
          {
            type: "image",
            id: ChatAttachmentId.make("removed"),
            name: "removed.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ],
      }),
    );
    await act(() => requireHook(hook).removeEditingAttachment("removed"));
    await screen.getByRole("button", { name: "Update queued message" }).click();
    await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());
    expect(mocks.editQueuedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          text: "Ultrathink:",
          edit: expect.objectContaining({ attachments: [] }),
        }),
      }),
    );
  });

  it("does not save a queued edit whose only prompt content is its response reference", async () => {
    const { hook } = setup();
    const response = {
      version: 1 as const,
      contextId: ComposerContextId.make("response-original-reply"),
      kind: "response",
      label: "Done.",
      payload: { messageId: "answer", text: "Done." },
    } satisfies ComposerContextRecord;
    const reply = formatInlineContextReference({
      kind: "response",
      contextId: response.contextId,
      label: response.label,
    });
    const messageId = MessageId.make("message-reply-only");
    const messages = [
      {
        id: messageId,
        text: `${reply} Fix the login form`,
        context: { version: 1 as const, records: [response] },
      },
    ];
    await using _screen = await render(view(THREAD_A, "queued", hook, messages));
    await act(() =>
      requireHook(hook).beginEdit({
        runId: RUN,
        messageId,
        text: `${reply} Fix the login form`,
        attachments: [],
      }),
    );

    await requireHook(hook).saveEdit(savedContent(`${reply}   `), () => {});

    expect(mocks.editQueuedRun).not.toHaveBeenCalled();
    expect(requireHook(hook).isEditing).toBe(true);
  });

  it("allows only a referenced response record to move with a queued edit to stash", async () => {
    const { hook } = setup();
    const response = {
      version: 1 as const,
      contextId: ComposerContextId.make("response-original-reply"),
      kind: "response",
      label: "Done.",
      payload: { messageId: "answer", text: "Done." },
    } satisfies ComposerContextRecord;
    const reply = formatInlineContextReference({
      kind: "response",
      contextId: response.contextId,
      label: response.label,
    });
    const referencedId = MessageId.make("message-referenced-reply");
    const unreferencedId = MessageId.make("message-unreferenced-reply");
    const messages = [
      {
        id: referencedId,
        text: `${reply} Check the tests`,
        context: { version: 1 as const, records: [response] },
      },
      {
        id: unreferencedId,
        text: "Check the tests",
        context: { version: 1 as const, records: [response] },
      },
    ];
    await using _screen = await render(view(THREAD_A, "queued", hook, messages));
    const edit = requireHook(hook);
    await act(() =>
      edit.beginEdit({
        runId: RUN,
        messageId: referencedId,
        text: `${reply} Check the tests`,
        attachments: [],
      }),
    );
    expect(requireHook(hook).canMoveEditToStash).toBe(true);
    await act(() =>
      edit.beginEdit({
        runId: RUN,
        messageId: unreferencedId,
        text: "Check the tests",
        attachments: [],
      }),
    );
    expect(requireHook(hook).canMoveEditToStash).toBe(false);
  });

  it("opens an edit with only the thread and machine records its text still mentions", async () => {
    const { hook } = setup();
    const thread = threadContextRecord(THREAD_B, "Support Any File Uploads");
    const machine = environmentContextRecord(ENV, "Build box");
    const unreferenced = threadContextRecord(THREAD_A, "Removed earlier");
    const messageId = MessageId.make("message-1");
    const text = `wait for ${formatInlineContextReference(threadContextReference(thread))} on ${formatInlineContextReference(environmentContextReference(machine))}`;
    const messages = [
      {
        id: messageId,
        text,
        context: { version: 1 as const, records: [thread, machine, unreferenced] },
      },
    ];
    await using _screen = await render(view(THREAD_A, "queued", hook, messages));

    await act(() => requireHook(hook).beginEdit({ runId: RUN, messageId, text, attachments: [] }));

    const draft = useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget);
    expect(draft?.prompt).toBe(text);
    expect(draft?.threadContexts).toEqual([thread]);
    expect(draft?.environmentContexts).toEqual([machine]);
  });

  it("saves only the thread mentions and attachments still in the edited message", async () => {
    const { hook } = setup();
    mocks.editQueuedRun.mockResolvedValue({ _tag: "Success" });
    const kept = threadContextRecord(THREAD_B, "Kept");
    const removed = threadContextRecord(THREAD_A, "Removed");
    const removedImageId = ChatAttachmentId.make("server-image-removed");
    const keptFileId = ChatAttachmentId.make("server-file-kept");
    const removedImageContextId = ComposerContextId.make("image_local-removed");
    const keptFileContextId = ComposerContextId.make("file_local-kept");
    const removedImage = {
      type: "image" as const,
      id: removedImageId,
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 67,
    };
    const keptFile = {
      type: "file" as const,
      id: keptFileId,
      name: "legacy.pdf",
      mimeType: "application/pdf",
      sizeBytes: 40,
    };
    const removedImageRecord = {
      version: 1 as const,
      kind: "image" as const,
      contextId: removedImageContextId,
      label: "image.png",
      attachmentId: removedImageId,
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 67,
    };
    const keptFileRecord = {
      version: 1 as const,
      kind: "file" as const,
      contextId: keptFileContextId,
      label: "legacy.pdf",
      attachmentId: keptFileId,
      name: "legacy.pdf",
      mimeType: "application/pdf",
      sizeBytes: 40,
    };
    const messageId = MessageId.make("message-1");
    const text = [
      formatInlineContextReference(threadContextReference(kept)),
      formatInlineContextReference(threadContextReference(removed)),
      formatInlineContextReference({
        kind: "image",
        contextId: removedImageContextId,
        label: "image.png",
      }),
    ].join(" and ");
    const messages = [
      {
        id: messageId,
        text,
        context: {
          version: 1 as const,
          nativeWorkflow: "omp-both" as const,
          records: [kept, removed, removedImageRecord, keptFileRecord],
        },
      },
    ];
    await using _screen = await render(view(THREAD_A, "queued", hook, messages));
    await act(() =>
      requireHook(hook).beginEdit({
        runId: RUN,
        messageId,
        text,
        attachments: [removedImage, keptFile],
      }),
    );
    const target = requireHook(hook).draftTarget;
    await act(() => {
      useComposerDraftStore.getState().setThreadContexts(target, [kept]);
      requireHook(hook).removeEditingAttachment(removedImageId);
    });

    const draft = useComposerDraftStore.getState().getComposerDraft(target);
    expect(draft?.prompt).not.toContain(removedImageContextId);
    await requireHook(hook).saveEdit(
      { ...savedContent(draft?.prompt ?? ""), threadContexts: draft?.threadContexts ?? [] },
      () => {},
    );

    expect(mocks.editQueuedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          text: draft?.prompt,
          edit: expect.objectContaining({
            attachments: [keptFile],
            context: {
              version: 1 as const,
              nativeWorkflow: "omp-both",
              records: [keptFileRecord, kept],
            },
          }),
        }),
      }),
    );
  });

  it("keeps an open edit when the user leaves the thread and comes back", async () => {
    const { hook } = setup();
    await using screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);

    await screen.rerender(view(THREAD_B, "queued", hook));
    expect(requireHook(hook).isEditing).toBe(false);
    await screen.rerender(view(THREAD_A, "queued", hook));

    expect(requireHook(hook).editingRunId).toBe(RUN);
    expect(
      useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget)?.prompt,
    ).toBe("changed");
  });

  it("moves a changed edit into the thread draft when its run starts while the user is away", async () => {
    const { hook } = setup();
    await using screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);

    await screen.rerender(view(THREAD_B, "queued", hook));
    expect(promptOf(THREAD_A)).toBe("");
    await act(() => setRuns(THREAD_A, "running"));

    expect(promptOf(THREAD_A)).toBe("changed");
  });

  const RUN_2 = RunId.make("run-2");
  type MidSave = {
    readonly hook: { current: HookResult | null };
    readonly screen: Awaited<ReturnType<typeof render>>;
  };
  const typeMore = ({ hook }: MidSave) =>
    act(() => useComposerDraftStore.getState().setPrompt(requireHook(hook).draftTarget, "newer"));
  const runStarts = async ({ hook, screen }: MidSave) => {
    await act(() => setRuns(THREAD_A, "running"));
    await screen.rerender(view(THREAD_A, "running", hook));
  };
  const cancel = ({ hook }: MidSave) => act(() => requireHook(hook).cancelEdit());
  it.each([
    {
      during: "the run starts",
      editingRunId: null,
      threadPrompt: "",
      errors: [null],
      act: runStarts,
    },
    {
      during: "the user types more",
      editingRunId: RUN,
      threadPrompt: "",
      errors: ["The earlier edit was saved. Review your newer changes and save again."],
      act: typeMore,
    },
    {
      during: "the user cancels the edit",
      editingRunId: null,
      threadPrompt: "",
      errors: [null],
      act: cancel,
    },
    {
      during: "the user cancels the edit and the save fails",
      editingRunId: RUN,
      threadPrompt: "",
      reply: "Failure" as const,
      errors: ["Could not save the edited queued message."],
      act: cancel,
    },
    {
      during: "the user edits another queued message",
      editingRunId: null,
      threadPrompt: "",
      errors: [null],
      act: ({ hook }: MidSave) =>
        act(() =>
          requireHook(hook).beginEdit({
            runId: RUN_2,
            messageId: MessageId.make("message-2"),
            text: "second",
            attachments: [],
          }),
        ),
    },
    {
      during: "the user types more and the run starts",
      editingRunId: null,
      threadPrompt: "newer",
      act: async (midSave: MidSave) => {
        await typeMore(midSave);
        await runStarts(midSave);
      },
    },
  ])("settles a mid-save edit when $during", async (scenario) => {
    const { hook } = setup();
    appAtomRegistry.set(mocks.threadRuns(runsKey(THREAD_A)), [
      { id: RUN, status: "queued" },
      { id: RUN_2, status: "queued" },
    ]);
    let finishSave: (result: { readonly _tag: "Success" | "Failure" }) => void = () => {};
    mocks.editQueuedRun.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    await using screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);

    const setThreadError = vi.fn();
    // Not inside act(): act would hold the projection update until the save settles.
    const saved = requireHook(hook).saveEdit(savedContent("changed"), setThreadError);
    await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());
    // The server applied the edit; the projection or the user moves on before its acknowledgement.
    await scenario.act({ hook, screen });
    finishSave({ _tag: scenario.reply ?? "Success" });
    await act(() => saved);

    expect(setThreadError.mock.calls).toEqual(
      (scenario.errors ?? []).map((error) => [THREAD_A.threadId, error]),
    );
    expect(requireHook(hook).editingRunId).toBe(scenario.editingRunId);
    expect(promptOf(THREAD_A)).toBe(scenario.threadPrompt);
  });

  it("leaves a newer edit alone when a save from before navigation finishes", async () => {
    const { hook } = setup();
    let finishSave: (result: { readonly _tag: "Success" }) => void = () => {};
    mocks.editQueuedRun.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    await using screen = await render(view(THREAD_A, "queued", hook));
    await beginChangedEdit(hook);
    // Not inside act(): act would hold the rerenders until the save settles.
    const saved = requireHook(hook).saveEdit(savedContent("changed"), () => {});
    await vi.waitFor(() => expect(mocks.editQueuedRun).toHaveBeenCalledOnce());

    // Leaving the thread unmounts the chat view; coming back mounts a new one.
    await screen.rerender(<AppAtomRegistryProvider>{null}</AppAtomRegistryProvider>);
    await screen.rerender(view(THREAD_A, "queued", hook));
    expect(requireHook(hook).isSaving).toBe(true);
    await beginChangedEdit(hook);
    await act(() =>
      useComposerDraftStore.getState().setPrompt(requireHook(hook).draftTarget, "newer"),
    );

    finishSave({ _tag: "Success" });
    await act(() => saved);

    expect(requireHook(hook).editingRunId).toBe(RUN);
    expect(requireHook(hook).isSaving).toBe(false);
    expect(
      useComposerDraftStore.getState().getComposerDraft(requireHook(hook).draftTarget)?.prompt,
    ).toBe("newer");
  });
});
