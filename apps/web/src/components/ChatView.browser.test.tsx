import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { WsRpcProtocolClient } from "@t3tools/client-runtime/rpc";
import * as Effect from "effect/Effect";
import {
  WS_METHODS,
  ORCHESTRATION_V2_WS_METHODS,
  type KnowledgeSnapshot,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { setLanguagePreference } from "~/i18n";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "./ThreadRouteView";

import { AppRoot } from "~/AppRoot";
import { projectKnowledgeQuery } from "./knowledge/useProjectKnowledge";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import { useRightPanelStore } from "~/rightPanelStore";
import { usePromptStashStore } from "~/promptStashStore";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { cancelPreparingComposerImages } from "~/components/chat/preparingComposerImages";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { getRouter } from "~/router";
import { makeThreadProjectionFixture } from "../test-fixtures";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  assistantItem,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  runningRun,
  threadWithHistory,
  withSteerableTurn,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render, stubGlobal } from "../../test/render";
import { draftSendState } from "./chat/chatViewSend";
import { toastManager } from "./ui/toast";
import { formatInlineContextReference } from "~/lib/composerContextReferences";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { threadContextReference } from "~/lib/composerContextRecords";
import { releaseDraftAttachments, useAttachmentUploadStore } from "~/lib/attachmentUploadQueue";
import {
  encodeComposerContextFragment,
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
} from "@t3tools/shared/composerContextClipboard";

const threadStreamFailure = vi.hoisted(() => ({
  threadId: null as string | null,
  kind: "empty" as "empty" | "cached",
  delivered: new Set<string>(),
}));

const stashAttachmentCheck = vi.hoisted(() => ({
  started: vi.fn(),
  pending: null as Promise<void> | null,
}));
const acceptAttachmentUploads = vi.hoisted(() => ({ enabled: false }));
vi.mock(import("~/lib/attachmentUploadQueue"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    startAttachmentUpload: (input) => {
      if (!acceptAttachmentUploads.enabled) return actual.startAttachmentUpload(input);
      actual.useAttachmentUploadStore.setState((state) => ({
        uploadsByImageId: {
          ...state.uploadsByImageId,
          [input.image.id]: {
            status: "ready",
            environmentId: input.environmentId,
            attachmentId: `test-${input.image.id}`,
          },
        },
      }));
    },
    verifyStashedAttachmentUpload: async (input) => {
      if (!stashAttachmentCheck.pending) return actual.verifyStashedAttachmentUpload(input);
      stashAttachmentCheck.started();
      await stashAttachmentCheck.pending;
      return { status: "missing" };
    },
  };
});

const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

const rejectSend = vi.hoisted(() => ({ pending: null as (() => void) | null, enabled: false }));

const sendGate = vi.hoisted(() => ({
  started: false,
  completion: null as Promise<void> | null,
  runTransitionUpdate: null as (() => void | Promise<void>) | null,
  promptRef: null as { current: string } | null,
}));

const worktreeBranchRefs = vi.hoisted(() => ({
  hold: false,
  resolver: null as
    | ((
        refs: ReadonlyArray<{
          name: string;
          current: boolean;
          isDefault: boolean;
          worktreePath: null;
        }>,
      ) => void)
    | null,
  requests: [] as string[],
  launches: [] as object[],
}));

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer, Effect, Stream, contracts] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
    import("effect/Effect"),
    import("effect/Stream"),
    import("@t3tools/contracts"),
  ]);
  const streamFailure = new Error("stream failed");
  const failingClient = (client: WsRpcProtocolClient): WsRpcProtocolClient =>
    new Proxy(client, {
      get: (target, property, receiver) => {
        const method = Reflect.get(target, property, receiver) as unknown;
        if (typeof method !== "function") return method;
        if (property === contracts.WS_METHODS.vcsListRefs) {
          return (input: { readonly cwd: string }) => {
            if (input.cwd === "/workspace/render-43905") {
              return Effect.succeed({
                refs: [{ name: "feature", current: true, isDefault: false, worktreePath: null }],
                isRepo: true,
                hasPrimaryRemote: false,
                nextCursor: null,
                totalCount: 1,
              });
            }
            if (worktreeBranchRefs.hold) {
              worktreeBranchRefs.requests.push(input.cwd);
              return Effect.callback((resume) => {
                worktreeBranchRefs.resolver = (refs) => {
                  worktreeBranchRefs.resolver = null;
                  resume(
                    Effect.succeed({
                      refs,
                      isRepo: true,
                      hasPrimaryRemote: false,
                      nextCursor: null,
                      totalCount: refs.length,
                    }),
                  );
                };
              });
            }
            return method(input);
          };
        }
        if (property === contracts.WS_METHODS.subscribeVcsStatus) {
          return (input: { readonly cwd: string }) =>
            input.cwd === "/workspace/render-43905"
              ? Stream.concat(
                  Stream.make({
                    _tag: "snapshot" as const,
                    local: {
                      isRepo: true,
                      hasPrimaryRemote: false,
                      isDefaultRef: false,
                      refName: "feature",
                      hasWorkingTreeChanges: false,
                      workingTree: { files: [], insertions: 0, deletions: 0 },
                      branchChanges: { baseRef: "main", insertions: 150, deletions: 97 },
                    },
                    remote: null,
                  }),
                  Stream.never,
                )
              : method(input);
        }
        if (property === contracts.ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          return (command: import("@t3tools/contracts").OrchestrationV2Command) =>
            rejectSend.enabled && command.type === "message.dispatch"
              ? Effect.callback<
                  { sequence: number },
                  InstanceType<typeof contracts.OrchestrationV2DispatchCommandError>
                >((resume) => {
                  rejectSend.pending = () =>
                    resume(
                      Effect.fail(
                        new contracts.OrchestrationV2DispatchCommandError({
                          commandId: command.commandId,
                          commandType: command.type,
                          message: "The server rejected this send.",
                        }),
                      ),
                    );
                })
              : method(command);
        }
        if (property === contracts.ORCHESTRATION_V2_WS_METHODS.launchThread) {
          return (input: { readonly threadId: ThreadId }) => {
            worktreeBranchRefs.launches.push(input);
            const projection = makeThreadProjectionFixture();
            return Effect.succeed({
              threadId: input.threadId,
              projection: {
                ...projection,
                thread: { ...projection.thread, id: input.threadId },
              },
              resumed: false,
              sequence: 1,
            });
          };
        }
        if (property !== contracts.ORCHESTRATION_V2_WS_METHODS.subscribeThread) return method;
        return (input: { readonly threadId: ThreadId }) => {
          const stream = method(input);
          if (input.threadId !== threadStreamFailure.threadId) return stream;
          if (
            threadStreamFailure.kind === "cached" &&
            !threadStreamFailure.delivered.has(input.threadId)
          ) {
            threadStreamFailure.delivered.add(input.threadId);
            return Stream.concat(stream.pipe(Stream.take(2)), Stream.fail(streamFailure));
          }
          return Stream.fail(streamFailure);
        };
      },
    });
  const driver: FakeDriver = {
    ...fakeDriver,
    connect: (entry) =>
      Effect.map(fakeDriver.connect(entry), (lease) => ({
        ...lease,
        session: { ...lease.session, client: failingClient(lease.session.client) },
      })),
  };
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, driver) };
});

vi.mock(import("./chat/draftHeroTransition"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    runMobileComposerTransition: (
      update: () => void | Promise<void>,
      options: Parameters<typeof actual.runMobileComposerTransition>[1],
    ) => {
      const completion = sendGate.completion;
      if (completion === null) return actual.runMobileComposerTransition(update, options);
      sendGate.started = true;
      sendGate.runTransitionUpdate = update;
      return completion;
    },
  };
});

const renders = vi.hoisted(() => ({ screen: vi.fn(), composer: vi.fn() }));

vi.mock(import("./chat/useComposerTriggerState"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useComposerTriggerState: (...args: Parameters<typeof actual.useComposerTriggerState>) => {
      renders.composer();
      return actual.useComposerTriggerState(...args);
    },
  };
});

vi.mock(import("./chat/useComposerSend"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useComposerSend: (input: Parameters<typeof actual.useComposerSend>[0]) => {
      renders.screen();
      sendGate.promptRef = input.promptRef;
      return actual.useComposerSend(input);
    },
  };
});

const compactHistory = threadWithHistory("compact-mid-turn", 2);
const compactRunning = runningRun(compactHistory.id, "compact-live-run", 3, "compact-live-user");
const stashLeaveThread = threadWithHistory("thread-stash-leave", 1);
const toolHistory = threadWithHistory("tool-render", 1);
const toolRun = { ...toolHistory.runs[0]!, status: "running" as const, completedAt: null };
installFakeEnvironment([
  { ...toolHistory, runs: [toolRun] },
  { ...compactHistory, runs: [...compactHistory.runs, compactRunning] },
  stashLeaveThread,
  threadWithHistory("thread-stream-empty", 1),
  threadWithHistory("thread-stream-cached", 1),
  threadWithHistory("thread-send-destination", 1),
  threadWithHistory("thread-rejected-send", 1),
  threadWithHistory("thread-rejected-image-send", 1),
  threadWithHistory("thread-held-image-send", 1),
]);

function withAppStyles(): Disposable {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

async function withTestViewport(width: number, height: number): Promise<AsyncDisposable> {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return {
    async [Symbol.asyncDispose]() {
      await page.viewport(previous.width, previous.height);
    },
  };
}

function isolateComposerDrafts(): Disposable {
  const reset = () => {
    const state = useComposerDraftStore.getState();
    const drafts = [
      ...Object.values(state.draftsByThreadKey),
      ...Object.values(state.sendingDraftsByThreadKey),
    ];
    for (const key of new Set([
      ...Object.keys(state.draftsByThreadKey),
      ...Object.keys(state.sendingDraftsByThreadKey),
      ...Object.keys(state.draftThreadsByThreadKey),
    ])) {
      cancelPreparingComposerImages(key);
    }
    releaseDraftAttachments(drafts.flatMap((draft) => [...draft.images, ...draft.files]));
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
    useComposerDraftStore.persist.clearStorage();
    useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  };
  reset();
  return { [Symbol.dispose]: reset };
}

const returningUserSettings = () =>
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

const failThreadStream = (threadId: ThreadId, kind: "empty" | "cached") => {
  threadStreamFailure.threadId = threadId;
  threadStreamFailure.kind = kind;
  threadStreamFailure.delivered.clear();
  return {
    [Symbol.dispose]() {
      threadStreamFailure.threadId = null;
      threadStreamFailure.delivered.clear();
    },
  };
};

async function mountThread(threadId: ThreadId) {
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
  );
  await router.load();
  return render(<AppRoot router={router} />, { router: false });
}

const streamError = () => page.getByText("stream failed");

it("renders tool starts and finishes in the timeline without rendering ChatView", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const history = toolHistory;
  const run = toolRun;
  await using _app = await mountThread(history.id);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  const rows = environmentThreadDetails.quietVisibleTurnItemsAtom(
    scopeThreadRef(ENVIRONMENT_ID, history.id),
  );
  const command = async (ordinal: number, status: "running" | "completed") => {
    const id = TurnItemId.make(`tool-${ordinal}`);
    const base = assistantItem(history.id, run.id, id, ordinal, "");
    await emitThreadEvent(history.id, {
      type: "turn-item.updated",
      payload: {
        ...base,
        id,
        ordinal,
        status,
        completedAt: status === "completed" ? base.updatedAt : null,
        type: "command_execution",
        input: ordinal === 2 ? "pwd" : `echo tool-${ordinal}`,
        output: "",
        ...(status === "completed" ? { exitCode: 0 } : {}),
      },
    });
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(rows).find((row) => row.item.id === id)?.item.status).toBe(status),
    );
  };
  await command(2, "running");
  await command(2, "completed");
  await vi.waitFor(() => expect(composerSyncStatus()).toBeNull());
  expect(renders.screen).toHaveBeenCalled();
  expect(renders.composer).toHaveBeenCalled();
  renders.screen.mockClear();
  renders.composer.mockClear();
  await command(3, "running");
  await vi.waitFor(() => expect(document.body.innerText).toContain("Running echo"));
  await command(3, "completed");
  await vi.waitFor(() => expect(document.body.innerText).not.toContain("Running echo"));
  expect(renders.screen).not.toHaveBeenCalled();
  expect(renders.composer).not.toHaveBeenCalled();
});

it("keeps /compact in the slash menu while a turn runs", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  await using _app = await mountThread(compactHistory.id);
  await expect.element(page.getByText(`Answer 1 for ${compactHistory.id}.`)).toBeVisible();
  const compact = page.getByRole("option", { name: /^\/compact/ });
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  await userEvent.type(page.getByTestId("composer-editor"), "/compact");
  await expect.element(compact).toBeVisible();
});
it.each([false, true])(
  "labels /clear during a running turn with preparing image=%s",
  async (withImage) => {
    using _drafts = isolateComposerDrafts();
    returningUserSettings();
    let finishCompression = () => {};
    const compressed = new Promise<void>((resolve) => {
      finishCompression = resolve;
    });
    using _compression = {
      [Symbol.dispose]: () => {
        compression.gate = null;
        finishCompression();
      },
    };
    if (withImage) compression.gate = compressed;
    await using _app = await mountThread(compactHistory.id);
    const editor = page.getByTestId("composer-editor");
    await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    if (withImage) {
      await userEvent.keyboard("/clear ");
      clipboardData.items.add(new File(["image"], "shot.png", { type: "image/png" }));
    } else {
      clipboardData.setData("text/plain", "[Reply](t3-context://v1/response/response_gone) ");
    }
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    if (!withImage) {
      await userEvent.keyboard("/clear ");
      await expect.element(page.getByRole("button", { name: "Submit message" })).toBeVisible();
      await userEvent.keyboard("{Enter}");
      await expect
        .element(page.getByText("Your next message starts a fresh session"))
        .toBeVisible();
    } else {
      await expect
        .element(page.getByRole("button", { name: /^(Steer|Queue) message$/ }))
        .toBeVisible();
    }
  },
);

const composerSyncStatus = () => document.querySelector("[data-composer-sync-status]");

const recoverThreadStream = async () => {
  threadStreamFailure.threadId = null;
  await act(() => window.dispatchEvent(new Event("focus")));
  await vi.waitFor(() => expect(streamError().query()).toBeNull(), {
    interval: 50,
    timeout: 10_000,
  });
};

it("keeps a saved prompt when leaving its chat during attachment verification", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  using _styles = withAppStyles();
  using _drafts = isolateComposerDrafts();
  const thread = stashLeaveThread;
  returningUserSettings();
  const entryId = "stash-leave";
  let finishCheck!: () => void;
  stashAttachmentCheck.started.mockClear();
  stashAttachmentCheck.pending = new Promise((resolve) => {
    finishCheck = resolve;
  });
  using _cleanup = {
    [Symbol.dispose]: () => {
      finishCheck();
      stashAttachmentCheck.pending = null;
      usePromptStashStore.getState().takeEntry(entryId);
    },
  };
  usePromptStashStore.getState().stashEntry({
    id: entryId,
    createdAt: "2026-01-01T00:00:00.000Z",
    prompt: "Review these notes",
    attachments: [],
    files: [
      {
        id: "file-notes",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        attachmentId: "attachment-notes",
        environmentId: ENVIRONMENT_ID,
      },
    ],
    droppedImageNames: [],
  });
  const draftId = DraftId.make("draft-stash-leave");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-stash-leave-draft"),
    });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for thread-stash-leave.")).toBeVisible();
  await page.getByRole("button", { name: /^Stashed prompts/ }).click();
  await page.getByRole("button", { name: /^Restore stashed prompt/ }).click();
  await vi.waitFor(() => expect(stashAttachmentCheck.started).toHaveBeenCalledOnce());
  await router.navigate({ to: `/draft/${draftId}` });
  await expect.element(page.getByText("Answer 0 for thread-stash-leave.")).not.toBeInTheDocument();
  await act(finishCheck);
  expect(usePromptStashStore.getState().entries.map((entry) => entry.id)).toContain(entryId);
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, thread.id))
      ?.prompt ?? "",
  ).toBe("");
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _drafts = isolateComposerDrafts();
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a thread without detail shows its stored stream failure instead of loading text", async () => {
  using _drafts = isolateComposerDrafts();
  const threadId = ThreadId.make("thread-stream-empty");
  using _stream = failThreadStream(threadId, "empty");
  returningUserSettings();
  await using _app = await mountThread(threadId);

  await expect.element(streamError(), { timeout: 10_000 }).toBeVisible();
  expect(composerSyncStatus()).toBeNull();

  await recoverThreadStream();
  await expect.element(page.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
});

it("a thread with cached detail shows its stored stream failure instead of sync text", async () => {
  using _drafts = isolateComposerDrafts();
  const threadId = ThreadId.make("thread-stream-cached");
  using _stream = failThreadStream(threadId, "cached");
  returningUserSettings();
  await using _app = await mountThread(threadId);

  await expect
    .element(page.getByText(`Answer 0 for ${threadId}.`), { timeout: 10_000 })
    .toBeVisible();
  await expect.element(streamError(), { timeout: 10_000 }).toBeVisible();
  expect(composerSyncStatus()).toBeNull();

  await recoverThreadStream();
});

it("removes a rejected optimistic message and keeps the new draft", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  rejectSend.enabled = true;
  try {
    await using _app = await mountThread(ThreadId.make("thread-rejected-send"));
    await expect.element(page.getByText("Answer 0 for thread-rejected-send.")).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    await userEvent.keyboard("Rejected prompt{Enter}");
    await vi.waitFor(() => expect(rejectSend.pending).not.toBeNull());
    await expect.element(page.getByText("Rejected prompt", { exact: true })).toBeVisible();
    await userEvent.keyboard("New draft");
    rejectSend.pending?.();
    await expect.element(page.getByText("The server rejected this send.")).toBeVisible();
    await expect
      .element(page.getByText("Rejected prompt", { exact: true }))
      .not.toBeInTheDocument();
    expect(editor.element().textContent).toContain("New draft");
  } finally {
    rejectSend.enabled = false;
    rejectSend.pending = null;
  }
});

it("copying a failed text-and-image message preserves its image", async () => {
  using _drafts = isolateComposerDrafts();
  rejectSend.enabled = true;
  acceptAttachmentUploads.enabled = true;
  useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  using _uploads = {
    [Symbol.dispose]: () => {
      acceptAttachmentUploads.enabled = false;
      useAttachmentUploadStore.setState({ uploadsByImageId: {} });
    },
  };
  try {
    await using _app = await mountThread(ThreadId.make("thread-rejected-image-send"));
    await expect.element(page.getByText("Answer 0 for thread-rejected-image-send.")).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await userEvent.click(editor);
    await userEvent.type(editor, "Describe this");
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      ),
      (character) => character.charCodeAt(0),
    );
    const pasted = new DataTransfer();
    pasted.items.add(new File([png], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: pasted, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(rejectSend.pending).not.toBeNull());
    await userEvent.keyboard("New draft");
    rejectSend.pending?.();
    await expect.element(page.getByText("The server rejected this send.")).toBeVisible();

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          copied.setData(type, await blob.text());
        }
      }
    });
    await page
      .getByRole("region", { name: "Notifications" })
      .getByText("Copy message", { exact: true })
      .click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );

    expect(editor.element().textContent).toContain("Describe this");
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  } finally {
    rejectSend.enabled = false;
    rejectSend.pending = null;
  }
});

it("a send finishing after navigation leaves the open thread's composer alone", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const origin = ThreadId.make("thread-send-origin");
  const draftId = DraftId.make("draft-send-origin");
  const destination = ThreadId.make("thread-send-destination");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: origin,
    });
  let finishTransition = () => {};
  const completion = new Promise<void>((resolve) => {
    finishTransition = resolve;
  });
  sendGate.started = false;
  sendGate.completion = completion;
  using _sendGate = {
    [Symbol.dispose]() {
      sendGate.started = false;
      sendGate.completion = null;
      sendGate.runTransitionUpdate = null;
      sendGate.promptRef = null;
    },
  };
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await userEvent.type(editor, "origin message");
  await userEvent.click(page.getByRole("button", { name: "Submit message", exact: true }));
  const originRouteKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, origin));
  await vi.waitFor(() => {
    expect(draftSendState(originRouteKey).sendInFlight.current).toBe(true);
    expect(sendGate.started).toBe(true);
  });

  await act(() => router.navigate({ href: `/${ENVIRONMENT_ID}/${destination}` }));
  await expect.element(page.getByText(`Answer 0 for ${destination}.`)).toBeVisible();
  await userEvent.click(editor);
  await userEvent.type(editor, "destination draft");
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(editor).toHaveTextContent("destination draft");
  const cursor = window.getSelection()?.anchorOffset;
  expect(cursor).toBe("destination draft".length - 1);

  await act(async () => {
    const update = sendGate.runTransitionUpdate;
    if (update === null) throw new Error("Draft transition did not start");
    await update();
    finishTransition();
  });
  await vi.waitFor(() => expect(draftSendState(originRouteKey).sendInFlight.current).toBe(false));
  expect(sendGate.promptRef?.current).toBe("destination draft");
  await expect.element(editor).toHaveTextContent("destination draft");
  expect(window.getSelection()?.anchorOffset).toBe(cursor);
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, destination))
      ?.prompt,
  ).toBe("destination draft");
});

it("Enter on an empty composer while a send is in flight shows no toast", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const origin = ThreadId.make("thread-send-empty-enter");
  const draftId = DraftId.make("draft-send-empty-enter");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: origin,
    });
  let finishTransition = () => {};
  sendGate.started = false;
  sendGate.completion = new Promise<void>((resolve) => {
    finishTransition = resolve;
  });
  using _sendGate = {
    [Symbol.dispose]() {
      finishTransition();
      sendGate.started = false;
      sendGate.completion = null;
      sendGate.runTransitionUpdate = null;
      sendGate.promptRef = null;
    },
  };
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await userEvent.type(editor, "first message");
  await userEvent.click(page.getByRole("button", { name: "Submit message", exact: true }));
  const originRouteKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, origin));
  await vi.waitFor(() => {
    expect(draftSendState(originRouteKey).sendInFlight.current).toBe(true);
    expect(sendGate.started).toBe(true);
  });
  using toasts = vi.spyOn(toastManager, "add");
  const stillSending = () =>
    toasts.mock.calls.filter(([toast]) => toast.title === "Still sending your previous message.");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(sendGate.promptRef?.current).toBe(""));
  await userEvent.keyboard("{Enter}");
  expect(stillSending()).toHaveLength(0);
  await userEvent.keyboard("second{Enter}");
  await vi.waitFor(() => expect(stillSending()).toHaveLength(1));
});

it.each([1, 2])(
  "holds Enter while %i images compress and cancels on edit or Escape",
  async (count) => {
    using _drafts = isolateComposerDrafts();
    returningUserSettings();
    let finishCompression!: () => void;
    compression.gate = new Promise<void>((resolve) => {
      finishCompression = resolve;
    });
    using _compression = {
      [Symbol.dispose]: () => {
        compression.gate = null;
        finishCompression();
      },
    };
    await using _app = await mountThread(ThreadId.make("thread-held-image-send"));
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("Answer 0 for thread-held-image-send.")).toBeVisible();
    await userEvent.click(editor);
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      ),
      (character) => character.charCodeAt(0),
    );
    const clipboardData = new DataTransfer();
    for (let index = 0; index < count; index++) {
      clipboardData.items.add(new File([png], `shot-${index}.png`, { type: "image/png" }));
    }
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await userEvent.keyboard("check image{Enter}");
    const waiting = page.getByText(
      count === 1 ? "Sending once image is ready" : "Sending once 2 images are ready",
    );
    await expect.element(waiting).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Sending when ready" }))
      .toHaveAttribute("aria-busy", "true");
    await userEvent.keyboard(" now");
    await expect.element(waiting).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");
    await userEvent.keyboard("{Enter}");
    await expect.element(waiting).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(waiting).not.toBeInTheDocument();
  },
);

it("Cmd+W closes the selected right-panel tabs together", async () => {
  await using _viewport = await withTestViewport(1280, 800);
  const thread = threadWithHistory("thread-close-selected-tabs", 1);
  using _environment = installFakeEnvironment([thread]);
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const panels = useRightPanelStore.getState();
  panels.open(threadRef, "diff");
  panels.openFile(threadRef, "notes.md");
  panels.openFile(threadRef, "routes.ts");
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });

  const tab = (name: string) => page.getByRole("button", { name, exact: true });
  await userEvent.click(tab("notes.md"), { modifiers: ["Shift"] });
  await expect.element(tab("notes.md")).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Meta>}w{/Meta}");
  await expect.element(tab("notes.md")).not.toBeInTheDocument();
  await expect.element(tab("routes.ts")).not.toBeInTheDocument();
  await expect.element(tab("Diff")).toHaveAttribute("aria-pressed", "true");

  await userEvent.keyboard("{Meta>}w{/Meta}");
  await expect.element(tab("Diff")).not.toBeInTheDocument();
});

it("opening Settings without a page event closes the composer model picker and permissions menu", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-29219");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-29219"),
    });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();

  // The desktop menu's open-settings accelerator navigates with no key or pointer event in the page.
  await act(() => router.navigate({ to: "/settings" }));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await expect.element(search).not.toBeInTheDocument();

  await act(() => router.navigate({ to: "/draft/$draftId", params: { draftId } }));
  await page.getByRole("button", { name: /^Permissions: / }).click();
  // The modal Settings dialog aria-hides everything outside it, so match text, not role.
  const permissions = page.getByText("Allow commands and edits without prompts.").last();
  await expect.element(permissions).toBeVisible();
  await act(() => router.navigate({ to: "/settings" }));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await expect.element(permissions).not.toBeInTheDocument();
});

it("keeps a long phone title clear of navigation and opens thread details from Tools", async () => {
  await using _viewport = await withTestViewport(320, 740);
  using _styles = withAppStyles();
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const thread = {
    ...threadWithHistory("phone-header", 1),
    title: "Review the release notes for the new mobile application",
  };
  using _environment = installFakeEnvironment([thread]);
  const planId = "903204c2-a18c-4322-8232-88f9efb47702";
  using _knowledge = answerRpc(WS_METHODS.projectsKnowledgeRead, () =>
    Effect.succeed({
      entries: [
        {
          id: planId,
          kind: "plan",
          title: "Release checklist",
          body: "## Steps\n- [ ] Publish the release",
          category: "",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
          author: "user",
          source: null,
          planId: null,
          dependsOn: [],
          priority: "normal",
          done: false,
          threadId: null,
          personal: false,
          shared: false,
          comments: [],
        },
      ],
      revision: "initial",
      pins: [{ entryId: planId, threadId: thread.id }],
      repositoryEnabled: false,
      toolsEnabled: true,
      memoryEnabled: false,
    } satisfies KnowledgeSnapshot),
  );
  // Previous threads share this project and may have cached an empty pin list.
  appAtomRegistry.refresh(projectKnowledgeQuery(ENVIRONMENT_ID, PROJECT_ID));
  await using _app = await mountThread(thread.id);
  const title = page.getByRole("button", { name: `Thread actions for ${thread.title}` });
  await expect.element(title).toBeVisible();
  const sidebar = page.getByRole("button", { name: "Toggle main sidebar" });
  const branch = page.getByRole("button", { name: "Branch / Worktree" });
  const tools = page.getByRole("button", { name: "Tools", exact: true });
  await expect.element(tools).toBeVisible();
  let previousRight = 0;
  for (const control of [sidebar, title, branch, tools]) {
    const box = control.element().getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(previousRight);
    expect(box.width).toBeGreaterThanOrEqual(control === title ? 150 : 44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    previousRight = box.right;
  }
  expect(previousRight).toBeLessThanOrEqual(window.innerWidth);
  await tools.click();
  const details = page.getByRole("menuitemcheckbox", { name: "Thread details" });
  await expect.element(details).toBeVisible();
  await details.click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  const panel = page.getByRole("dialog", { name: "Thread details" });
  await expect.element(panel).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();

  const knowledge = page.getByRole("dialog", { name: "Project knowledge" });
  await tools.click();
  await page.getByRole("menuitem", { name: "Project knowledge" }).click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.element(knowledge).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(knowledge).not.toBeInTheDocument();

  await tools.click();
  await page.getByRole("menuitem", { name: "Release checklist" }).click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.element(knowledge).toBeVisible();
  await expect.element(knowledge.getByRole("button", { name: "Implement" })).toBeVisible();
  await knowledge.getByRole("button", { name: "Close project knowledge" }).click();
  await expect.element(knowledge).not.toBeInTheDocument();
});

it("opens the focused composer control and closes the existing branch popup", async () => {
  await using _viewport = await withTestViewport(1024, 768);
  using _drafts = isolateComposerDrafts();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  returningUserSettings();
  const draftId = DraftId.make("composer-control-popup");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("composer-control-popup"),
      worktreePath: "/workspace/render-43905",
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await page.getByRole("button", { name: "Toggle thread details panel" }).click();
  const branch = await vi.waitFor(() => {
    const trigger = document.querySelector<HTMLButtonElement>(
      '[data-thread-details-panel] [aria-label^="Branch:"]:not(:disabled)',
    );
    expect(trigger).not.toBeNull();
    return trigger!;
  });
  await act(() => branch.click());
  const search = page.getByPlaceholder("Search refs...");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
  await expect
    .element(page.getByText("Allow commands and edits without prompts.").last())
    .toBeVisible();
  await expect.element(search).not.toBeInTheDocument();
});

it("a new thread on a branch with changes opens them from thread details", async () => {
  await using _viewport = await withTestViewport(390, 844);
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const draftId = DraftId.make("draft-43905");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-43905"),
      // Its own checkout, so the status subscription is this test's and not an earlier one's.
      worktreePath: "/workspace/render-43905",
    });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Thread details" }).click();
  const changesRow = page.getByRole("button", { name: /^Changes\s*vs main\s*\+150/ });
  // The row already shows the branch's totals, so it has to open them.
  await expect.element(changesRow).toBeEnabled();

  await changesRow.click();
  // The panel reads the draft's checkout; without one it asks for a thread instead.
  await expect.element(page.getByText("Loading changes...")).toBeVisible();
});

it("steers the first queued message from an empty composer using the alternate shortcut", async () => {
  using _drafts = isolateComposerDrafts();
  const history = threadWithHistory("steer-first-queued", 3);
  const [active, first, second] = history.runs;
  using _environment = installFakeEnvironment([
    withSteerableTurn(
      {
        ...history,
        runs: [
          active!,
          ...[first!, second!].map((run) => ({
            ...run,
            status: "queued" as const,
            startedAt: null,
            completedAt: null,
          })),
        ],
        items: history.items.filter((item) => item.type === "user_message"),
      },
      active!.id,
    ),
  ]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    followUpBehavior: "queue",
    sendShortcut: "enter",
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await using _app = await mountThread(history.id);
  await expect.element(page.getByRole("button", { name: "Send now" }).first()).toBeEnabled();
  await page.getByTestId("composer-editor").click();
  const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().filter(
        (command) =>
          typeof command === "object" &&
          command !== null &&
          "type" in command &&
          command.type === "queued-message.promote-to-steer",
      ),
    ).toEqual([
      expect.objectContaining({
        threadId: history.id,
        queuedRunId: first!.id,
        targetRunId: active!.id,
      }),
    ]);
  });
});

it("does not offer /clear while editing a queued message", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const name = "clear-queued-edit";
  const history = threadWithHistory(name, 2);
  using _environment = installFakeEnvironment([
    {
      ...history,
      runs: [
        { ...history.runs[0]!, status: "running", completedAt: null },
        { ...history.runs[1]!, status: "queued", startedAt: null, completedAt: null },
      ],
      items: history.items.filter((item) => item.id !== name + "-assistant-1"),
    },
  ]);
  await using _app = await mountThread(history.id);
  await page.getByRole("button", { name: "Edit queued message" }).click();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}/");
  await expect.element(page.getByRole("option", { name: /^\/model/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /^\/clear/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByText("Your next message starts a fresh session"))
    .not.toBeInTheDocument();
});

it("offers /fork and forks from the last completed response", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const name = "fork-menu";
  const history = threadWithHistory(name, 2);
  using _environment = installFakeEnvironment([history]);
  await using _app = await mountThread(history.id);
  await expect.element(page.getByText(`Answer 1 for ${history.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "/fork");
  await expect.element(page.getByRole("option", { name: /^\/fork/ })).toBeVisible();
  expect(page.getByRole("option", { name: /^\/fork/ }).element().textContent).toContain(
    "Fork from the last response",
  );
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find(
        (command) =>
          typeof command === "object" &&
          command !== null &&
          "type" in command &&
          command.type === "thread.fork",
      ),
      "/fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: history.id,
        sourcePoint: { type: "run", runId: history.runs[1]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message Thread ${name} fork`, exact: true }))
    .toBeVisible();
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, history.id))
      ?.prompt ?? "",
  ).toBe("");
});

it("opens the launching thread from the breadcrumb without a first message sender", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const parent = threadWithHistory("launcher", 1);
  const worker = { ...threadWithHistory("worker", 1), launchedFrom: { threadId: parent.id } };
  using _environment = installFakeEnvironment([parent, worker]);
  await using _app = await mountThread(worker.id);
  const origin = page.getByRole("button", { name: `Launched by: ${parent.title}` });
  await expect.element(origin).toBeVisible();
  await origin.click();
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
});

it("keeps typing out of the main composer when a focused side chat disappears", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const parent = threadWithHistory("parent-focus", 1);
  const sideChat = {
    ...threadWithHistory("side-focus", 1),
    lineage: {
      rootThreadId: parent.id,
      parentThreadId: parent.id,
      relationshipToParent: "fork" as const,
      sideChat: true,
    },
  };
  using _environment = installFakeEnvironment([parent, sideChat]);
  await using _app = await mountThread(parent.id);
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  await act(() => useRightPanelStore.getState().openSideChat(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();
  const pane = document.querySelector<HTMLElement>(`[data-side-chat-pane="${sideChat.id}"]`)!;
  const editor = page.elementLocator(
    pane.querySelector<HTMLElement>('[data-testid="composer-editor"]')!,
  );
  await userEvent.click(editor);
  await userEvent.keyboard("before");
  using _removed = installFakeEnvironment([parent, { ...sideChat, deleted: true }]);
  await expect.element(page.getByText("This thread was deleted.")).toBeVisible();
  await userEvent.keyboard("after");
  expect(document.activeElement).toBe(pane);
  expect(useComposerDraftStore.getState().getComposerDraft(parentRef)?.prompt ?? "").toBe("");
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = {
    ...threadWithHistory("side-fork", 1),
    lineage: {
      rootThreadId: parent.id,
      parentThreadId: parent.id,
      relationshipToParent: "fork" as const,
      sideChat: true,
    },
  };
  using _environment = installFakeEnvironment([parent, sideChat]);
  await using _app = await mountThread(parent.id);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  await act(() =>
    useRightPanelStore
      .getState()
      .openSideChat(scopeThreadRef(ENVIRONMENT_ID, parent.id), sideChat.id),
  );
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();
  const sideEditorElement = await vi.waitFor(() => {
    const editor = document.querySelector<HTMLElement>(
      `[data-side-chat-pane="${sideChat.id}"] [data-testid="composer-editor"]`,
    );
    expect(editor).not.toBeNull();
    return editor!;
  });
  const sideEditor = page.elementLocator(sideEditorElement);
  await userEvent.click(sideEditor);
  await userEvent.type(sideEditor, "/fork");
  await expect.element(page.getByRole("option", { name: /^\/fork/ })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find(
        (command) =>
          typeof command === "object" &&
          command !== null &&
          "type" in command &&
          command.type === "thread.fork",
      ),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message Thread side-fork fork`, exact: true }))
    .toBeVisible();
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, sideChat.id))
      ?.prompt ?? "",
  ).toBe("");
});

it("/fork from the command menu leaves a draft with an image alone, as sending /fork does", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  using _drafts = isolateComposerDrafts();
  acceptAttachmentUploads.enabled = true;
  useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  using _uploads = {
    [Symbol.dispose]: () => {
      acceptAttachmentUploads.enabled = false;
      useAttachmentUploadStore.setState({ uploadsByImageId: {} });
    },
  };
  returningUserSettings();
  const history = threadWithHistory("fork-attachments", 1);
  using _environment = installFakeEnvironment([history]);
  await using _app = await mountThread(history.id);
  await expect.element(page.getByText(`Answer 0 for ${history.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    ),
    (character) => character.charCodeAt(0),
  );
  const pasted = new DataTransfer();
  pasted.items.add(new File([png], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: pasted, bubbles: true, cancelable: true }),
    );
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await userEvent.type(editor, "/fork");
  await expect.element(page.getByRole("option", { name: /^\/fork/ })).toBeVisible();
  await userEvent.click(page.getByRole("option", { name: /^\/fork/ }));

  await expect
    .poll(
      () =>
        dispatchedCommands().filter(
          (command) =>
            typeof command === "object" &&
            command !== null &&
            "type" in command &&
            command.type === "thread.fork",
        ),
      { timeout: 1_000 },
    )
    .toHaveLength(0);
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
});

it.each([
  { driver: "omp", buttons: ["Orchestrate", "Workflowz"], workflow: "omp-both" },
  { driver: "omo", buttons: ["Start a parallel workflow"], workflow: "omo-parallel" },
  { driver: "omo", buttons: ["Ultrawork"], workflow: "omo-ulw" },
])(
  "keeps $workflow workflow triggers out of the editor and the submitted message text",
  async ({ driver, buttons, workflow }) => {
    await using _viewport = await withTestViewport(1400, 900);
    using _styles = withAppStyles();
    using _drafts = isolateComposerDrafts();
    returningUserSettings();
    const instanceId = ProviderInstanceId.make(driver);
    const history = {
      ...threadWithHistory(`workflow-${driver}`, 1),
      modelSelection: { instanceId, model: "gpt-5.4" },
    };
    using _environment = installFakeEnvironment([history], {
      settings: { providerInstances: { [instanceId]: { driver, enabled: true } } },
      providers: [
        { ...CODEX_PROVIDER, instanceId, driver, version: driver === "omp" ? "19.8.6" : "5.1.160" },
      ],
    });
    await using _app = await mountThread(history.id);
    await expect.element(page.getByText(`Answer 0 for ${history.id}.`)).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    const text = `Check the ${driver} adapter`;
    await userEvent.type(editor, text);
    for (const name of buttons) {
      const button = page.getByRole("button", { name, exact: true });
      await button.click();
      await expect.element(button).toHaveAttribute("aria-pressed", "true");
      await expect.element(editor).toHaveTextContent(text);
      expect(editor.element().textContent).not.toMatch(/ulw|ultrawork|orchestrate|workflowz/i);
    }
    await page.getByRole("button", { name: "Submit message", exact: true }).click();
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({
          type: "message.dispatch",
          threadId: history.id,
          text,
          context: { version: 1, records: [], nativeWorkflow: workflow },
        }),
      ),
    );
    await expect.element(editor).not.toHaveTextContent(text);
    for (const name of buttons) {
      const button = page.getByRole("button", { name, exact: true });
      await expect.element(button).toHaveAttribute("aria-pressed", "true");
      await button.click();
      await expect.element(button).toHaveAttribute("aria-pressed", "false");
    }
  },
);

it("keeps phone composer actions usable when a draft wraps on a narrow screen", async () => {
  await using _viewport = await withTestViewport(390, 844);
  using _styles = withAppStyles();
  using _drafts = isolateComposerDrafts();
  const thread = threadWithHistory("phone-composer", 2);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    planModeEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await using _app = await mountThread(thread.id);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  const mode = page.getByRole("button", { name: /Click to enter plan mode/ });
  await mode.click();
  await page.getByRole("button", { name: /Click to return to normal build mode/ }).click();
  await userEvent.click(editor);
  const text = "Please review the changes to the responsive controls in this project.";
  await userEvent.keyboard(text);
  await page.viewport(320, 620);
  const send = page.getByRole("button", { name: "Submit message" });
  await expect.element(send).toBeEnabled();
  await expect.element(mode).toBeVisible();
  const editorBounds = editor.element().getBoundingClientRect();
  const sendBounds = send.element().getBoundingClientRect();
  expect(editorBounds.right).toBeLessThanOrEqual(sendBounds.left);
  expect(sendBounds.right).toBeLessThanOrEqual(window.innerWidth);
  expect(mode.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(sendBounds.bottom);
  await send.click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "message.dispatch", text }),
    ),
  );
});

it("keeps a phone's live command and original background results in one accessible activity group", async () => {
  await using _viewport = await withTestViewport(390, 844);
  using _styles = withAppStyles();
  using _drafts = isolateComposerDrafts();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    toolCallVisibility: "showAll",
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setLanguagePreference("zh");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const thread = threadWithHistory("phone-live", 1);
  const run = thread.runs[0]!;
  const user = thread.items[0]!;
  if (user.type !== "user_message") throw new Error("Expected a user message");
  const base = assistantItem(
    thread.id,
    run.id,
    "updates",
    1,
    "正在检查 `OMP` 的兼容性。\n\n我会先核对命令，再验证每个版本的会话控制。\n\n- 对照 `get_state` 返回值\n- 检查子代理的任务记录",
  );
  const notice = (name: string, ordinal: number) => ({
    ...base,
    type: "system_notice" as const,
    id: TurnItemId.make(name),
    ordinal,
    level: "info" as const,
    message: `<system-notice>\nBackground job ${name} has completed.\nResume your work using the result below.\n${name} passed.\n</system-notice>`,
  });
  using _environment = installFakeEnvironment([
    {
      ...withSteerableTurn(thread, run.id),
      title: "Cox 对 OMP 的适配情况",
      items: [
        { ...user, text: "看看现在 Cox 对 OMP 的适配情况" },
        base,
        notice("Platforms", 2),
        {
          ...base,
          type: "reasoning",
          id: TurnItemId.make("review"),
          ordinal: 3,
          text: "检查独立安装包",
        },
        notice("SnapshotGC", 4),
        {
          ...base,
          type: "command_execution",
          id: TurnItemId.make("build"),
          ordinal: 5,
          status: "running",
          completedAt: null,
          input: "pnpm build",
        },
        notice("Forms", 6),
      ],
    },
  ]);
  await using _app = await mountThread(thread.id);
  const toggle = page.getByRole("button", { name: /正在运行 pnpm/ });
  await expect.element(toggle).toBeVisible();
  await expect.element(toggle.getByText("5 步", { exact: true })).toBeVisible();
  expect(document.body.textContent).not.toContain("<system-notice>");
  await expect.element(page.getByText(/^已用时 /)).toBeVisible();
  await toggle.click();
  const job = page.getByRole("button", { name: "后台任务已结束 · Platforms" });
  await expect.element(job).toBeVisible();
  await job.click();
  await expect.element(page.getByText(/Platforms passed\./)).toBeVisible();
  await toggle.click();
  await expect.element(job).not.toBeInTheDocument();
});

it("sends /computer only to a new isolated side chat", async () => {
  using _styles = withAppStyles();
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const history = threadWithHistory("computer-scope", 2);
  using _environment = installFakeEnvironment([history]);
  await using _app = await mountThread(history.id);

  await expect.element(page.getByText(`Answer 1 for ${history.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.type(editor, "/computer");
  await expect.element(page.getByRole("option", { name: /^\/computer/ })).toBeVisible();
  await userEvent.keyboard(" Goal: preview with color Forest. Completed: form open.");
  await userEvent.keyboard("{Enter}");
  const startTask = page.getByRole("button", { name: "Start computer task" });
  await expect.element(startTask).toBeVisible();
  expect(dispatchedCommands()).not.toContainEqual(expect.objectContaining({ type: "thread.fork" }));
  await startTask.click();

  await vi.waitFor(() => {
    const fork = dispatchedCommands().find(
      (command) =>
        typeof command === "object" &&
        command !== null &&
        "type" in command &&
        command.type === "thread.fork" &&
        "targetThreadId" in command,
    );
    expect(fork).toEqual(
      expect.objectContaining({
        sourceThreadId: history.id,
        sideChat: true,
        isolatedSideChat: true,
      }),
    );
    if (!fork || typeof fork !== "object" || !("targetThreadId" in fork)) {
      throw new Error("Expected an isolated target thread");
    }
    expect(
      dispatchedCommands().filter(
        (command) =>
          typeof command === "object" &&
          command !== null &&
          "type" in command &&
          command.type === "message.dispatch",
      ),
    ).toEqual([
      expect.objectContaining({
        threadId: fork.targetThreadId,
        text: "Goal: preview with color Forest. Completed: form open.",
        attachments: [],
      }),
    ]);
  });
});

it("bare /side opens a new side chat without sending a message", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const history = threadWithHistory("side-bare", 1);
  using _environment = installFakeEnvironment([history]);
  await using _app = await mountThread(history.id);

  await expect.element(page.getByText(`Answer 0 for ${history.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.type(editor, "/side");
  await expect.element(page.getByRole("option", { name: /^\/side/ })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() => {
    const fork = dispatchedCommands().find(
      (command) =>
        typeof command === "object" &&
        command !== null &&
        "type" in command &&
        command.type === "thread.fork" &&
        "sourceThreadId" in command &&
        command.sourceThreadId === history.id,
    );
    expect(fork).toEqual(expect.objectContaining({ sourceThreadId: history.id, sideChat: true }));
    if (!fork || typeof fork !== "object" || !("targetThreadId" in fork)) {
      throw new Error("Expected a side-chat target thread");
    }
    const targetThreadId = String(fork.targetThreadId);
    expect(
      dispatchedCommands().filter(
        (command) =>
          typeof command === "object" &&
          command !== null &&
          "type" in command &&
          command.type === "message.dispatch",
      ),
    ).toEqual([]);
    expect(document.querySelector(`[data-side-chat-pane="${targetThreadId}"]`)).not.toBeNull();
    const unconfirmed = Array.from({ length: sessionStorage.length }, (_, index) => {
      const key = sessionStorage.key(index) ?? "";
      return key.startsWith("t3code.side-chat-unconfirmed-fork.")
        ? (sessionStorage.getItem(key) ?? "")
        : "";
    }).filter(Boolean);
    expect(unconfirmed).not.toContainEqual(expect.stringContaining("messageId"));
  });
});

it("keeps pasted keys out of the editor and draft even on a server without secure refs", async () => {
  using _styles = withAppStyles();
  using _drafts = isolateComposerDrafts();
  const thread = threadWithHistory("secret-paste", 1);
  using _environment = installFakeEnvironment([thread]);
  returningUserSettings();
  await using _app = await mountThread(thread.id);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const fake = `ghp_${"aB12".repeat(9)}`;
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", `Keep this\nTOKEN=${fake}`);
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByText("TOKEN", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Secure all" })).toBeDisabled();
  expect(editor.element().textContent).toContain("Keep this");
  expect(editor.element().textContent).not.toContain(fake);
  expect(JSON.stringify(useComposerDraftStore.getState())).not.toContain(fake);
  await userEvent.keyboard("{Enter}");
  expect(
    dispatchedCommands().some((command) => JSON.stringify(command).includes("Keep this")),
  ).toBe(false);
  await userEvent.click(page.getByRole("button", { name: "Remove TOKEN" }));
});

const pastedPictureHtml = '<img src="https://example.com/shot.png">';
it.each([
  { kind: "beside the picture", html: "thread-and-picture" },
  { kind: "and only the picture in its HTML", html: "picture" },
] as const)(
  "pasting a chat message with a thread link $kind keeps the text, chip and picture",
  async ({ html }) => {
    const thread = threadWithHistory(`paste-${html}-target`, 1);
    const linked = threadWithHistory(`paste-${html}-source`, 1);
    using _environment = installFakeEnvironment([thread, linked]);
    returningUserSettings();
    await using _app = await mountThread(thread.id);

    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    const record = threadContextRecord(scopeThreadRef(ENVIRONMENT_ID, linked.id), linked.title);
    const text = `See ${formatInlineContextReference(threadContextReference(record))}`;
    const fragment = encodeComposerContextFragment({
      version: 1,
      source: { environmentId: ENVIRONMENT_ID, threadId: linked.id },
      records: [record],
    });
    if (!fragment) throw new Error("Could not encode the thread context fragment");
    const clipboardData = new DataTransfer();
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      ),
      (character) => character.charCodeAt(0),
    );
    clipboardData.setData("text/plain", text);
    clipboardData.setData(COMPOSER_CONTEXT_CLIPBOARD_MIME, fragment);
    clipboardData.setData(
      "text/html",
      html === "picture"
        ? pastedPictureHtml
        : `<p>See <a href="t3-context://v1/thread/${record.contextId}">${linked.title}</a></p>${pastedPictureHtml}`,
    );
    clipboardData.items.add(new File([png], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    await vi.waitFor(() => expect(editor.element().textContent).toContain("See"));
    expect(editor.element().textContent).toContain(linked.title);
    const preview = page.getByRole("button", { name: "Preview shot.png", exact: true });
    await vi.waitFor(() => expect(preview.elements()).toHaveLength(1));
    await expect.element(preview).toBeEnabled();
  },
);

it("inserts another project's folder from the composer mention menu", async () => {
  const thread = threadWithHistory("project-folder-mention", 1);
  using _environment = installFakeEnvironment(
    [thread],
    [
      {
        id: ProjectId.make("shared-library"),
        title: "Shared library",
        workspaceRoot: "/workspace/shared library",
      },
    ],
  );
  returningUserSettings();
  await using _app = await mountThread(thread.id);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("@shared");
  await expect.element(page.getByText("Shared library", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("button", { name: "Preview /workspace/shared library" }))
    .toBeVisible();
});

it("a folder dropped with the caret inside the prompt keeps its path", async () => {
  const thread = threadWithHistory("folder-drop", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("fix this bug{ArrowLeft}{ArrowLeft}{ArrowLeft}");

  const dropTarget = document.querySelector("[data-chat-workspace-drop-target]");
  const folder = new File([], "reports");
  const folderDrag = (type: string) => {
    const event = new DragEvent(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: {
        types: ["Files"],
        files: [folder],
        items: [
          {
            kind: "file",
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
        ],
        dropEffect: "none",
      },
    });
    return event;
  };
  {
    using _bridge = stubGlobal("coxDesktop", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dropTarget?.dispatchEvent(folderDrag("dragenter"));
    });
    await act(() => {
      dropTarget?.dispatchEvent(folderDrag("drop"));
    });
  }

  await expect.element(page.getByRole("button", { name: "Preview /tmp/reports" })).toBeVisible();
  expect(editor.element().textContent).toContain("fix this");
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  using _styles = withAppStyles();
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // The suggestion is the composer's placeholder with a Tab hint until it is accepted.
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await using _viewport = await withTestViewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [deletedPath] }));
  await router.load();
  const leftDeletedThread = new Promise<string>((resolve) => {
    const unsubscribe = router.history.subscribe(() => {
      if (router.history.location.pathname === deletedPath) return;
      unsubscribe();
      resolve(router.history.location.pathname);
    });
  });
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });

  expect(await leftDeletedThread).toBe("/");
});

it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await userEvent.keyboard("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a sent message keeps its prompt in the saved draft until its file finishes uploading", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  using _styles = withAppStyles();
  using _drafts = isolateComposerDrafts();
  const thread = threadWithHistory("thread-56383", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  const pendingUploads: XMLHttpRequest[] = [];
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    pendingUploads.push(this);
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    ),
    (character) => character.charCodeAt(0),
  );
  const pasted = new DataTransfer();
  pasted.items.add(new File([png], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: pasted, bubbles: true, cancelable: true }),
    );
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview shot.png", exact: true }))
    .toBeEnabled();

  await userEvent.click(editor);
  await userEvent.keyboard("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(_send).toHaveBeenCalled());

  expect(dispatchedCommands()).not.toContainEqual(
    expect.objectContaining({ type: "message.dispatch" }),
  );
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toContain(
    "Summarise the slowest steps",
  );
  for (const xhr of pendingUploads) {
    xhr.dispatchEvent(new ProgressEvent("error"));
  }
  await vi.waitFor(() =>
    expect(draftSendState(scopedThreadKey(threadRef)).sendInFlight.current).toBe(false),
  );
});

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${beta.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

it("a confirmed sidebar rename shows the new title while the server is saving it", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  const thread = threadWithHistory("rename-pending", 1);
  using _environment = installFakeEnvironment([thread], {
    holdCommand: (command) => command.type === "thread.metadata.update",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const threadKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const row = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>(
      `[role="button"][data-sidebar-row="${threadKey}"]`,
    );
    expect(element).not.toBeNull();
    return element!;
  });
  await userEvent.click(page.elementLocator(row));
  await userEvent.keyboard("{F2}");
  const input = await vi.waitFor(() => {
    const element = document.querySelector<HTMLInputElement>(
      `[data-sidebar-row="${threadKey}"] input`,
    );
    expect(element).not.toBeNull();
    expect(document.activeElement).toBe(element);
    return element!;
  });
  await userEvent.fill(page.elementLocator(input), "Deployment tasks");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(
      dispatchedCommands().some(
        (command) =>
          typeof command === "object" &&
          command !== null &&
          "type" in command &&
          command.type === "thread.metadata.update",
      ),
    ).toBe(true),
  );

  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${threadKey}"] input`)).toBeNull(),
  );
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).toContain(
      "Deployment tasks",
    ),
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).not.toContain(
    thread.title,
  );
});

it("keeps a control tabbed to from outside the page focused when the window regains focus", async () => {
  await using _viewport = await withTestViewport(1400, 900);
  const thread = threadWithHistory("window-focus-tab-in", 1);
  using _environment = installFakeEnvironment([thread]);
  returningUserSettings();
  await using _app = await mountThread(thread.id);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  const nextFrames = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
    );

  window.dispatchEvent(new Event("blur"));
  await userEvent.tab();
  const tabbedTo = document.activeElement;
  expect(tabbedTo).not.toBe(editor.element());
  expect(tabbedTo?.matches(":focus-visible")).toBe(true);
  window.dispatchEvent(new Event("focus"));
  await nextFrames();
  expect(document.activeElement).toBe(tabbedTo);

  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  await expect.element(editor).toHaveFocus();
});

function worktreeSendScope(cwd: string, draftId: string) {
  const projectId = ProjectId.make(`project-${draftId}`);
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, projectId);
  const resolvedDraftId = DraftId.make(draftId);
  worktreeBranchRefs.hold = true;
  worktreeBranchRefs.resolver = null;
  worktreeBranchRefs.requests = [];
  worktreeBranchRefs.launches = [];
  useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, resolvedDraftId, {
    threadId: ThreadId.make(`thread-${draftId}`),
    branch: null,
    worktreePath: null,
    envMode: "worktree",
  });
  return {
    projectId,
    draftId: resolvedDraftId,
    async open() {
      const environment = installFakeEnvironment([], {
        projects: [{ id: projectId, title: "Worktree send", workspaceRoot: cwd }],
      });
      const layout = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
        Effect.succeed({ commands: [] }),
      );
      const router = getRouter(
        createMemoryHistory({ initialEntries: [`/draft/${resolvedDraftId}`] }),
      );
      await router.load();
      const app = await render(<AppRoot router={router} />, { router: false });
      return {
        async [Symbol.asyncDispose]() {
          await app[Symbol.asyncDispose]();
          layout[Symbol.dispose]();
          environment[Symbol.dispose]();
          worktreeBranchRefs.hold = false;
          worktreeBranchRefs.resolver = null;
          worktreeBranchRefs.requests = [];
          worktreeBranchRefs.launches = [];
        },
      };
    },
  };
}

it("waits for the default base branch before the first worktree send", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const scope = worktreeSendScope("/workspace/worktree-send-wait", "worktree-send-wait");
  await using _app = await scope.open();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await userEvent.type(editor, "Start the worktree");
  await userEvent.click(page.getByRole("button", { name: "Submit message", exact: true }));
  await vi.waitFor(() => expect(worktreeBranchRefs.resolver).not.toBeNull());
  expect(worktreeBranchRefs.launches).toHaveLength(0);
  expect(dispatchedCommands()).not.toContainEqual(
    expect.objectContaining({ type: "message.dispatch" }),
  );
  await act(() => {
    worktreeBranchRefs.resolver?.([
      { name: "main", current: true, isDefault: true, worktreePath: null },
    ]);
  });
  await vi.waitFor(() => expect(worktreeBranchRefs.launches).toHaveLength(1));
  expect(worktreeBranchRefs.launches[0]).toMatchObject({
    workspaceStrategy: { type: "worktree", baseRef: "main" },
  });
  expect(useComposerDraftStore.getState().getDraftSession(scope.draftId)?.branch).toBe("main");
});

it("does not send when a base branch is picked while the default branch is loading", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const scope = worktreeSendScope("/workspace/worktree-send-picked", "worktree-send-picked");
  await using _app = await scope.open();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await userEvent.type(editor, "Keep this prompt");
  await userEvent.click(page.getByRole("button", { name: "Submit message", exact: true }));
  await vi.waitFor(() => expect(worktreeBranchRefs.resolver).not.toBeNull());
  await act(() => {
    useComposerDraftStore.getState().setDraftThreadContext(scope.draftId, { branch: "chosen" });
  });
  await act(() => {
    worktreeBranchRefs.resolver?.([
      { name: "main", current: true, isDefault: true, worktreePath: null },
    ]);
  });
  await expect
    .element(
      page.getByText("Draft changed while preparing this message. Review it and send again."),
    )
    .toBeVisible();
  expect(worktreeBranchRefs.launches).toHaveLength(0);
  expect(useComposerDraftStore.getState().getDraftSession(scope.draftId)?.branch).toBe("chosen");
  expect(useComposerDraftStore.getState().getComposerDraft(scope.draftId)?.prompt).toBe(
    "Keep this prompt",
  );
});

it("does not send when the draft changes while the default branch is loading", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const scope = worktreeSendScope("/workspace/worktree-send-edited", "worktree-send-edited");
  await using _app = await scope.open();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await userEvent.type(editor, "First prompt");
  await userEvent.click(page.getByRole("button", { name: "Submit message", exact: true }));
  await vi.waitFor(() => expect(worktreeBranchRefs.resolver).not.toBeNull());
  await userEvent.type(editor, " edited");
  await act(() => {
    worktreeBranchRefs.resolver?.([
      { name: "main", current: true, isDefault: true, worktreePath: null },
    ]);
  });
  await expect
    .element(
      page.getByText("Draft changed while preparing this message. Review it and send again."),
    )
    .toBeVisible();
  expect(worktreeBranchRefs.launches).toHaveLength(0);
  expect(useComposerDraftStore.getState().getComposerDraft(scope.draftId)?.prompt).toContain(
    "First prompt",
  );
});

it("sends a picked base branch without waiting for the default branch", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  const projectId = ProjectId.make("project-worktree-send-chosen");
  const draftId = DraftId.make("worktree-send-chosen");
  worktreeBranchRefs.hold = true;
  worktreeBranchRefs.resolver = null;
  worktreeBranchRefs.requests = [];
  worktreeBranchRefs.launches = [];
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, projectId), draftId, {
      threadId: ThreadId.make("thread-worktree-send-chosen"),
      branch: "chosen",
      worktreePath: null,
      envMode: "worktree",
    });
  using _environment = installFakeEnvironment([], {
    projects: [
      { id: projectId, title: "Worktree send", workspaceRoot: "/workspace/worktree-send-chosen" },
    ],
  });
  using _layout = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using _control = {
    [Symbol.dispose]() {
      worktreeBranchRefs.hold = false;
      worktreeBranchRefs.resolver = null;
      worktreeBranchRefs.requests = [];
      worktreeBranchRefs.launches = [];
    },
  };
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await userEvent.type(editor, "Use my branch");
  await userEvent.click(page.getByRole("button", { name: "Submit message", exact: true }));
  await vi.waitFor(() => expect(worktreeBranchRefs.launches).toHaveLength(1));
  expect(worktreeBranchRefs.launches[0]).toMatchObject({
    workspaceStrategy: { type: "worktree", baseRef: "chosen" },
  });
});

it("a failed send leaves an open queued-message edit alone", async () => {
  using _drafts = isolateComposerDrafts();
  returningUserSettings();
  rejectSend.enabled = true;
  try {
    const name = "queued-edit-send";
    const history = threadWithHistory(name, 2);
    const queued = {
      ...history.runs[1]!,
      status: "queued" as const,
      startedAt: null,
      completedAt: null,
    };
    const thread = {
      ...history,
      runs: [{ ...history.runs[0]!, status: "running" as const, completedAt: null }, queued],
      items: history.items.filter((item) => item.id !== `${name}-assistant-1`),
    };
    using _environment = installFakeEnvironment([thread]);
    await using _app = await mountThread(thread.id);
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    await userEvent.keyboard("Failed prompt{Enter}");
    await vi.waitFor(() => expect(rejectSend.pending).not.toBeNull());
    await page.getByRole("button", { name: "Edit queued message" }).first().click();
    await expect.element(editor).toHaveTextContent("Queued message");
    rejectSend.pending?.();
    await expect.element(page.getByText("The server rejected this send.")).toBeVisible();
    await expect.element(editor).toHaveTextContent("Queued message");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({
          type: "queued-run.edit",
          runId: queued.id,
          text: "Queued message",
        }),
      ),
    );
  } finally {
    rejectSend.enabled = false;
    rejectSend.pending = null;
  }
});

// regression: #65493
it("opening the sidebar sheet with its shortcut closes the composer model picker", async () => {
  using _styles = withAppStyles();
  await using _viewport = await withTestViewport(700, 800);
  returningUserSettings();
  const thread = threadWithHistory("thread-65493", 1);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await mountThread(thread.id);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();

  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][data-open]')).not.toBeNull(),
  );
  await expect.element(search).not.toBeInTheDocument();
});
