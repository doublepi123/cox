import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { makeThreadRequestsResolvedAnnouncer } from "@t3tools/client-runtime/state/thread-requests";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

vi.mock(import("../ChatMarkdown"), async (importOriginal) => ({
  ...(await importOriginal()),
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));

import { act, fakeTimers, render } from "../../../test/render";
import { useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { derivePendingUserInputProgress } from "../../pendingUserInput";
import type { PendingUserInput } from "../../session-logic";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { useComposerDraftStore } from "../../composerDraftStore";
import { threadContextReference } from "../../lib/composerContextRecords";
import { formatInlineContextReference } from "../../lib/composerContextReferences";
import { questionAttachmentDraftId } from "../../questionAttachments";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { Select, SelectTrigger } from "../ui/select";
import { ChatComposer, type ChatComposerHandle } from "./ChatComposer";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { pendingDraftWork } from "./pendingDraftWork";
import { usePendingThreadRequests } from "./usePendingThreadRequests";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const prompt = {
  requestId: RuntimeRequestId.make("question-navigation"),
  createdAt: "2026-10-09T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live" as const,
  questions: [0, 1, 2].map((index) => ({
    id: `question-${index}`,
    header: `Question ${index + 1}`,
    question: `Choose for question ${index + 1}`,
    options: [{ label: "Incremental", description: "One module at a time" }],
    multiSelect: false,
  })),
};

const mobilePrompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-mobile"),
  createdAt: "2026-11-15T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live",
  questions: [0, 1, 2, 3].map((index) => ({
    id: `mobile-question-${index}`,
    header: `Mobile question ${index + 1}`,
    question: `Choose for mobile question ${index + 1}`,
    options:
      index === 0
        ? Array.from({ length: 8 }, (_, optionIndex) => ({
            label: `Mobile option ${optionIndex + 1}`,
            description: `Touch target ${optionIndex + 1}`,
          }))
        : [{ label: "Continue", description: "Continue to the next question" }],
    multiSelect: index === 0,
  })),
};

const shortcutPrompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-shortcuts"),
  createdAt: "2026-10-31T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live",
  questions: [
    {
      id: "question",
      header: "Rollout",
      question: "How should this ship?",
      options: [{ label: "Incremental", description: "One module at a time" }],
      multiSelect: true,
    },
  ],
};

async function mobileSoftwareKeyboardScope() {
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  expect(Object.getOwnPropertyDescriptor(window, "visualViewport")?.value).toBeUndefined();
  expect(window.visualViewport).not.toBeNull();
  expect(window.visualViewport?.constructor.name).toBe("VisualViewport");
  expect(window.visualViewport?.height).toBe(844);
  return {
    async [Symbol.asyncDispose]() {
      await page.viewport(previousViewport.width, previousViewport.height);
    },
  };
}

function SoftwareKeyboardHost({ children }: { readonly children: ReactNode }) {
  useSoftwareKeyboardOpen();
  return children;
}

function MobileChatComposerFixture({
  request = mobilePrompt,
  attachments = false,
  omp = false,
}: {
  request?: PendingUserInput | null;
  attachments?: boolean;
  omp?: boolean;
}) {
  useSoftwareKeyboardOpen();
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
  return (
    <div
      data-testid="mobile-visual-viewport"
      className="fixed inset-x-0 top-0 flex flex-col justify-end overflow-hidden"
      style={{ height: "var(--visual-viewport-height, 100dvh)" }}
    >
      <div className="relative mt-auto">
        <ChatComposer
          composerDraftTarget={threadRef}
          environmentId={threadRef.environmentId}
          canOperateThread
          attachmentUploadsCapabilityKnown={false}
          supportsAttachmentUploads={false}
          supportsQuestionAttachments={attachments}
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
          readPromptHistory={() => ({ entries: [], earlier: null })}
          forceExpandedOnMobile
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
          pendingUserInputs={request ? [request] : []}
          activePendingProgress={
            request ? derivePendingUserInputProgress(request.questions, {}, 0) : null
          }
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
          lockedProvider={omp ? ProviderDriverKind.make("omp") : null}
          providerStatuses={
            omp
              ? [
                  {
                    driver: ProviderDriverKind.make("omp"),
                    instanceId: ProviderInstanceId.make("omp"),
                    installed: true,
                    enabled: true,
                    version: "19.8.6",
                    status: "ready",
                    auth: { status: "authenticated" },
                    checkedAt: "2026-12-21T00:00:00.000Z",
                    models: [
                      {
                        slug: "openai/gpt-5",
                        name: "GPT-5",
                        isCustom: false,
                        capabilities: null,
                      },
                    ],
                    slashCommands: [],
                    skills: [],
                  },
                ]
              : []
          }
          providerCatalogKnown={omp}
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
      </div>
    </div>
  );
}

function questionProjection(threadId: ThreadId, requestIds = ["first", "second"]) {
  const projection = makeThreadProjectionFixture();
  return {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runtimeRequests: requestIds.map((id) => ({
      id: RuntimeRequestId.make(id),
      nodeId: NodeId.make(id),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input" as const,
      status: "pending" as const,
      responseCapability: { type: "message" as const },
      createdAt: projection.updatedAt,
      resolvedAt: null,
    })),
    turnItems: requestIds.map((id, ordinal) => ({
      id: TurnItemId.make(id),
      threadId,
      runId: null,
      nodeId: NodeId.make(id),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed" as const,
      title: null,
      startedAt: projection.updatedAt,
      completedAt: projection.updatedAt,
      updatedAt: projection.updatedAt,
      type: "user_input_request" as const,
      requestId: RuntimeRequestId.make(id),
      questions: prompt.questions,
    })),
  } satisfies OrchestrationV2ThreadProjection;
}

interface ProbeProps {
  environmentId: EnvironmentId;
  projection: OrchestrationV2ThreadProjection;
  loading?: boolean;
}

function useProbeRequests({ environmentId, projection, loading = false }: ProbeProps) {
  const promptRef = useRef("");
  const composerRef = useRef(null);
  return usePendingThreadRequests({
    environmentId,
    activeThreadId: projection.thread.id,
    serverProjection: loading ? null : projection,
    supportsQuestionAttachments: false,
    composerDraftTarget: { environmentId, threadId: projection.thread.id },
    setComposerDraftPrompt: (target, prompt) =>
      useComposerDraftStore.getState().setPrompt(target, prompt),
    promptRef,
    composerRef,
    setThreadError: () => {},
  });
}

let requests: ReturnType<typeof usePendingThreadRequests>;

function PendingRequestsProbe(props: ProbeProps) {
  const state = useProbeRequests(props);
  useLayoutEffect(() => {
    requests = state;
  });
  return null;
}

it("retains answers, selections and question position after leaving chat, including while the projection reloads", async () => {
  using _timers = fakeTimers();
  const environmentId = EnvironmentId.make("remount-environment");
  const projection = questionProjection(threadRef.threadId);
  const probe = (loading = false) => (
    <PendingRequestsProbe environmentId={environmentId} projection={projection} loading={loading} />
  );
  await using screen = await render(probe());
  await act(() =>
    requests.onChangeActivePendingUserInputCustomAnswer("question-0", "Keep my text"),
  );
  await act(() => requests.onAdvanceActivePendingUserInput());
  await act(() => requests.onSelectActivePendingUserInputOption("question-1", "Incremental"));
  await act(() => requests.onAdvanceActivePendingUserInput());
  const expected = {
    activePendingQuestionIndex: 2,
    activePendingDraftAnswers: {
      "question-0": { customAnswer: "Keep my text" },
      "question-1": { selectedOptionValues: ["Incremental"] },
    },
  };
  expect(requests).toMatchObject(expected);

  // New thread and Settings both unmount the chat that owns this hook.
  await screen.rerender(null);
  await screen.rerender(probe());
  expect(requests).toMatchObject(expected);

  await screen.rerender(null);
  await screen.rerender(probe(true));
  expect(requests.activePendingUserInput).toBeNull();
  await screen.rerender(probe());
  expect(requests).toMatchObject(expected);
});

function QuestionPositionProbe(props: ProbeProps) {
  const state = useProbeRequests(props);
  return (
    <>
      <output>Question {state.activePendingQuestionIndex + 1}</output>
      <button
        type="button"
        onClick={() => state.onSelectActivePendingUserInputOption("question-0", "Incremental")}
      >
        Choose Incremental
      </button>
      <button type="button" onClick={() => state.onAdvanceActivePendingUserInput()}>
        Submit
      </button>
    </>
  );
}

it("stays on an unanswered question or one with pending draft work when the composer submits", async () => {
  const environmentId = EnvironmentId.make("unanswered-environment");
  await using screen = await render(
    <QuestionPositionProbe
      environmentId={environmentId}
      projection={questionProjection(threadRef.threadId)}
    />,
  );
  const submit = screen.getByRole("button", { name: "Submit" });
  await userEvent.click(submit);
  await expect.element(screen.getByRole("status")).toHaveTextContent("Question 1");

  await userEvent.click(screen.getByRole("button", { name: "Choose Incremental" }));
  const questionKey = questionAttachmentDraftId(
    environmentId,
    threadRef.threadId,
    "first",
    "question-0",
  );
  pendingDraftWork.begin(questionKey);
  try {
    await userEvent.click(submit);
    await expect.element(screen.getByRole("status")).toHaveTextContent("Question 1");
  } finally {
    pendingDraftWork.end(questionKey);
  }

  await userEvent.click(submit);
  await expect.element(screen.getByRole("status")).toHaveTextContent("Question 2");
});

function PanelProbe(props: ProbeProps) {
  const state = useProbeRequests(props);
  return (
    <>
      <button type="button">Elsewhere</button>
      <ComposerPendingUserInputPanel
        pendingUserInputs={state.pendingUserInputs}
        cwd={undefined}
        threadRef={threadRef}
        respondingRequestIds={[]}
        answers={state.activePendingDraftAnswers}
        questionIndex={state.activePendingQuestionIndex}
        onToggleOption={state.onSelectActivePendingUserInputOption}
        onAdvance={state.onAdvanceActivePendingUserInput}
        onDismiss={() => {}}
      />
    </>
  );
}

it("lets users review and clear an OMP card verdict before submitting", async () => {
  const projection = questionProjection(threadRef.threadId, ["form-card"]);
  const form = {
    ...projection,
    turnItems: projection.turnItems.map((item) => ({
      ...item,
      questions: [
        {
          ...prompt.questions[0]!,
          ompFormField: "card" as const,
          required: false,
          allowCustomAnswer: false,
          options: [
            { label: "Fix", description: "Fix" },
            { label: "Ignore", description: "Ignore" },
          ],
        },
      ],
    })),
  };
  const props = { environmentId: EnvironmentId.make("review-card"), projection: form };
  await using screen = await render(
    <>
      <PanelProbe {...props} />
      <PendingRequestsProbe {...props} />
    </>,
  );
  await expect.element(screen.getByText(/Leave a card unselected to skip it/)).toBeVisible();
  expect(requests.activePendingResolvedAnswers).toEqual({});
  const option = screen.getByRole("button", { name: /Ignore/ });
  await userEvent.click(option);
  await expect.element(option).toHaveAttribute("aria-pressed", "true");
  expect(requests.activePendingResolvedAnswers).toEqual({ "question-0": "Ignore" });
  await userEvent.click(option);
  await expect.element(option).toHaveAttribute("aria-pressed", "false");
  expect(requests.activePendingResolvedAnswers).toEqual({});
});

it("keeps OMP checkbox defaults on the first toggle or Other edit and allows a blank text field", async () => {
  const projection = questionProjection(threadRef.threadId, ["form-defaults"]);
  const form = {
    ...projection,
    turnItems: projection.turnItems.map((item) => ({
      ...item,
      questions: item.questions.map((question, index) =>
        index === 2
          ? { ...question, ompFormField: "text" as const, options: [], initialAnswer: "" }
          : {
              ...question,
              ompFormField: "choice" as const,
              multiSelect: true,
              initialSelections: ["Incremental"],
              options: [...question.options, { label: "Full", description: "Full" }],
            },
      ),
    })),
  };
  await using _screen = await render(
    <PendingRequestsProbe environmentId={EnvironmentId.make("form-defaults")} projection={form} />,
  );
  await act(() => requests.onSelectActivePendingUserInputOption("question-0", "Full"));
  await act(() => requests.onChangeActivePendingUserInputCustomAnswer("question-1", "Canary"));
  expect(requests.activePendingResolvedAnswers).toEqual({
    "question-0": ["Incremental", "Full"],
    "question-1": ["Incremental", "Canary"],
    "question-2": "",
  });
});

it("keeps keyboard focus on the options when an answer moves to the next question", async () => {
  await using screen = await render(
    <PanelProbe
      environmentId={EnvironmentId.make("focus-environment")}
      projection={questionProjection(threadRef.threadId)}
    />,
  );
  using _timers = fakeTimers();
  const option = screen.getByRole("button", { name: /Incremental/ });
  option.element().focus();
  await userEvent.keyboard("{Enter}");
  await act(() => vi.advanceTimersByTime(200));
  await expect.element(screen.getByText("Choose for question 2")).toBeVisible();
  await expect.element(option).toHaveFocus();
  await expect
    .element(screen.getByRole("group", { name: "Choose for question 2" }))
    .toContainElement(option.element() as HTMLElement);

  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
  elsewhere.element().focus();
  await userEvent.keyboard("1");
  await act(() => vi.advanceTimersByTime(200));
  await expect.element(screen.getByText("Choose for question 3")).toBeVisible();
  await expect.element(elsewhere).toHaveFocus();
});

it("isolates drafts by environment, thread and request and discards only resolved requests", async () => {
  using _timers = fakeTimers();
  const environmentId = EnvironmentId.make("scope-environment");
  const projection = questionProjection(threadRef.threadId);
  const scopes = [
    { environmentId, projection },
    { environmentId: EnvironmentId.make("other-environment"), projection },
    { environmentId, projection: questionProjection(ThreadId.make("other-thread")) },
    { environmentId, projection: questionProjection(threadRef.threadId, ["second", "first"]) },
  ];
  await using screen = await render(null);
  const show = (scope: ComponentProps<typeof PendingRequestsProbe>) =>
    screen.rerender(<PendingRequestsProbe {...scope} />);
  for (const [index, scope] of scopes.entries()) {
    await show(scope);
    expect(requests.activePendingQuestionIndex).toBe(0);
    expect(requests.activePendingDraftAnswers["question-0"]?.customAnswer).toBeUndefined();
    await act(() =>
      requests.onChangeActivePendingUserInputCustomAnswer("question-0", `Answer ${index}`),
    );
    await act(() => requests.onAdvanceActivePendingUserInput());
  }

  // "first" was answered on another device.
  await show({
    environmentId,
    projection: {
      ...projection,
      runtimeRequests: projection.runtimeRequests.map((request) =>
        request.id === "first"
          ? { ...request, status: "resolved", resolvedAt: projection.updatedAt }
          : request,
      ),
    },
  });
  expect(requests.activePendingUserInput?.requestId).toBe("second");
  await act(() =>
    makeThreadRequestsResolvedAnnouncer(
      environmentId,
      threadRef.threadId,
    )([{ id: RuntimeRequestId.make("second"), status: "pending" }]),
  );
  for (const [index, scope] of scopes.entries()) {
    await show(scope);
    expect(requests.activePendingQuestionIndex).toBe(index === 0 ? 0 : 1);
    expect(requests.activePendingDraftAnswers["question-0"]?.customAnswer).toBe(
      index === 0 ? undefined : `Answer ${index}`,
    );
  }
});

it.each<{ focus: string; control: ReactNode; toggles: boolean }>([
  { focus: "a page button", control: <button type="button" aria-label="Focused" />, toggles: true },
  {
    focus: "a dialog",
    control: (
      <div role="dialog">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a popup",
    control: (
      <div data-slot="menu-popup">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a menu",
    control: (
      <div role="menu">
        <button type="button" role="menuitem" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
  {
    focus: "a select",
    control: (
      <select aria-label="Focused">
        <option>One</option>
      </select>
    ),
    toggles: false,
  },
  {
    focus: "a closed select menu",
    control: (
      <Select>
        <SelectTrigger aria-label="Focused" />
      </Select>
    ),
    toggles: false,
  },
  {
    focus: "a combobox",
    control: <button type="button" role="combobox" aria-label="Focused" aria-expanded="false" />,
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus toggles an option: $toggles",
  async ({ control, toggles }) => {
    const onToggleOption = vi.fn();
    await using screen = await render(
      <>
        {control}
        <ComposerPendingUserInputPanel
          pendingUserInputs={[shortcutPrompt]}
          cwd={undefined}
          threadRef={threadRef}
          respondingRequestIds={[]}
          answers={{}}
          questionIndex={0}
          onToggleOption={onToggleOption}
          onAdvance={vi.fn()}
          onDismiss={vi.fn()}
        />
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    screen.getByLabelText("Focused").element().focus();

    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
  },
);

it("keeps a four-question prompt scrollable with 44px options when the visual viewport shrinks", async () => {
  await using _viewport = await mobileSoftwareKeyboardScope();
  await using screen = await render(
    <SoftwareKeyboardHost>
      <ComposerPendingUserInputPanel
        pendingUserInputs={[mobilePrompt]}
        cwd={undefined}
        threadRef={threadRef}
        respondingRequestIds={[]}
        answers={{}}
        questionIndex={0}
        onToggleOption={vi.fn()}
        onAdvance={vi.fn()}
        onDismiss={vi.fn()}
      />
    </SoftwareKeyboardHost>,
  );
  await expect.element(screen.getByText("1/4")).toBeVisible();
  const rows = Array.from(screen.container.querySelectorAll<HTMLElement>("button[aria-pressed]"));
  expect(rows).toHaveLength(8);
  for (const row of rows) {
    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  }
  const scroller = screen.container.querySelector<HTMLElement>(
    '[data-slot="scroll-area-viewport"]',
  );
  if (!scroller) throw new Error("Missing pending-question scroll viewport");
  await page.viewport(390, 480);
  await expect.poll(() => getComputedStyle(scroller).maxHeight).toBe("264px");
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  await act(() => {
    scroller.scrollTop = scroller.scrollHeight;
  });
  expect(scroller.scrollTop).toBeGreaterThan(0);
  const lastRow = rows.at(-1);
  if (!lastRow) throw new Error("Missing final pending-question option");
  expect(lastRow.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    scroller.getBoundingClientRect().bottom + 1,
  );
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
});

it("offers attachment paths for free text but not OMP choices or typed fields", async () => {
  await using _viewport = await mobileSoftwareKeyboardScope();
  const composer = (ompFormField: "text" | "input" | "choice") => {
    const question = prompt.questions[0]!;
    const request = {
      ...prompt,
      questions: [
        {
          ...question,
          ompFormField,
          allowCustomAnswer: true,
          ...(ompFormField === "choice" ? {} : { initialAnswer: "", options: [] }),
        },
      ],
    };
    return <MobileChatComposerFixture request={request} attachments />;
  };
  await using screen = await render(composer("text"));
  const attach = screen.getByRole("button", { name: /Attach files/ });
  await expect.element(attach).toBeVisible();
  await expect.element(screen.getByText(/attachments as file paths/)).toBeVisible();
  await screen.rerender(composer("input"));
  await expect.element(attach).not.toBeInTheDocument();
  await expect.element(screen.getByText(/only the field value/)).toBeVisible();
  await screen.rerender(composer("choice"));
  await expect.element(attach).not.toBeInTheDocument();
  await expect.element(screen.getByText(/option notes or images/)).toBeVisible();
});

it("offers OMP keywords on a phone draft but not while answering a question", async () => {
  await using _viewport = await mobileSoftwareKeyboardScope();
  await page.viewport(320, 844);
  const store = useComposerDraftStore.getState();
  store.setPrompt(threadRef, "Existing draft");
  await using screen = await render(<MobileChatComposerFixture omp request={null} />);
  const workflowz = screen.getByRole("button", { name: "Workflowz" });
  const orchestrate = screen.getByRole("button", { name: "Orchestrate" });
  await expect.element(workflowz).toBeVisible();
  await expect.element(orchestrate).toBeVisible();
  await expect.element(workflowz).toBeEnabled();
  await expect.element(orchestrate).toBeEnabled();
  await document.fonts.ready;

  const geometry = () => ({
    workflowz: workflowz.element().getBoundingClientRect(),
    orchestrate: orchestrate.element().getBoundingClientRect(),
  });
  const baseline = geometry();
  const [left, right] =
    baseline.workflowz.left <= baseline.orchestrate.left
      ? [baseline.workflowz, baseline.orchestrate]
      : [baseline.orchestrate, baseline.workflowz];
  expect(window.innerWidth).toBe(320);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
  for (const bounds of Object.values(baseline)) {
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
    expect(bounds.width).toBeGreaterThanOrEqual(44);
    expect(bounds.height).toBeGreaterThanOrEqual(44);
  }
  expect(baseline.workflowz.top).toBeCloseTo(baseline.orchestrate.top, 0);
  expect(right.left - left.right).toBeGreaterThanOrEqual(8);

  const expectStableGeometry = () => {
    const current = geometry();
    for (const name of ["workflowz", "orchestrate"] as const) {
      for (const key of ["left", "top", "width", "height"] as const) {
        expect(current[name][key]).toBeCloseTo(baseline[name][key], 0);
      }
    }
  };

  const transitions = [
    { click: workflowz, pressed: [true, false] as const, nativeWorkflow: "omp-workflowz" },
    { click: orchestrate, pressed: [true, true] as const, nativeWorkflow: "omp-both" },
    { click: workflowz, pressed: [false, true] as const, nativeWorkflow: "omp-orchestrate" },
    { click: orchestrate, pressed: [false, false] as const, nativeWorkflow: undefined },
  ];
  for (const transition of transitions) {
    await transition.click.click();
    await expect.element(workflowz).toHaveAttribute("aria-pressed", String(transition.pressed[0]));
    await expect
      .element(orchestrate)
      .toHaveAttribute("aria-pressed", String(transition.pressed[1]));
    expect(store.getComposerDraft(threadRef)?.nativeWorkflow).toBe(transition.nativeWorkflow);
    expectStableGeometry();
  }

  const editor = screen.getByTestId("composer-editor").element();
  expect(store.getComposerDraft(threadRef)?.prompt).toBe("Existing draft");
  expect(editor.textContent).toBe("Existing draft");

  await screen.rerender(<MobileChatComposerFixture omp />);
  await expect.element(workflowz).not.toBeInTheDocument();
  await expect.element(orchestrate).not.toBeInTheDocument();
  await act(() => store.clearComposerContent(threadRef));
});

it("keeps the integrated composer answer and submit controls above a 480px software keyboard", async () => {
  await using _viewport = await mobileSoftwareKeyboardScope();
  await using screen = await render(<MobileChatComposerFixture />);
  expect(
    getComputedStyle(document.documentElement).getPropertyValue("--visual-viewport-height").trim(),
  ).toBe("844px");
  await expect.element(screen.getByText("1/4")).toBeVisible();

  await page.viewport(390, 480);

  expect(window.visualViewport?.height).toBe(480);
  await expect
    .poll(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--visual-viewport-height")
        .trim(),
    )
    .toBe("480px");
  const scroller = screen.container.querySelector<HTMLElement>(
    '[data-slot="scroll-area-viewport"]',
  );
  if (!scroller) throw new Error("Missing integrated pending-question scroll viewport");
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  await act(() => {
    scroller.scrollTop = scroller.scrollHeight;
  });
  expect(scroller.scrollTop).toBeGreaterThan(0);
  const editor = screen.getByTestId("composer-editor").element();
  const submit = screen.getByRole("button", { name: "Next", exact: true }).element();
  for (const control of [editor, submit]) {
    const bounds = control.getBoundingClientRect();
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.bottom).toBeLessThanOrEqual(480);
    expect(bounds.height).toBeGreaterThan(0);
  }
});

it.each([
  { name: "sets the custom answer's image aside with its text", text: "Maybe this shade" },
  { name: "sets an image-only custom answer aside", text: "" },
])("$name when an option replaces it", async ({ text }) => {
  using _timers = fakeTimers();
  const environmentId = EnvironmentId.make(`displaced-attachments-environment-${text.length}`);
  const projection = questionProjection(threadRef.threadId, ["displaced"]);
  const threadDraft = { environmentId, threadId: projection.thread.id };
  const questionDraft = questionAttachmentDraftId(
    environmentId,
    projection.thread.id,
    "displaced",
    "question-0",
  );
  await using _screen = await render(
    <PendingRequestsProbe environmentId={environmentId} projection={projection} />,
  );
  if (text) {
    await act(() => requests.onChangeActivePendingUserInputCustomAnswer("question-0", text));
  }
  const image = (id: string) => ({
    type: "image" as const,
    id,
    name: `${id}.png`,
    mimeType: "image/png",
    sizeBytes: 5,
    previewUrl: `blob:${id}`,
    file: new File([id], `${id}.png`, { type: "image/png" }),
  });
  useComposerDraftStore.getState().addImages(questionDraft, [image("shade")]);

  let taken = false;
  await act(() => {
    taken = requests.onSelectActivePendingUserInputOption("question-0", "Incremental");
  });

  const store = useComposerDraftStore.getState();
  const ids = (draft: typeof threadDraft | typeof questionDraft) =>
    (store.getComposerDraft(draft)?.images ?? []).map(({ id }) => id);
  expect(taken).toBe(true);
  expect(store.getComposerDraft(threadDraft)?.prompt ?? "").toBe(text);
  expect(ids(threadDraft)).toContain("shade");
  expect(ids(questionDraft)).not.toContain("shade");
  // What is submitted: the option alone, or still the custom answer with its image.
  expect(requests.activePendingDraftAnswers["question-0"]).toMatchObject({
    customAnswer: "",
    selectedOptionValues: ["Incremental"],
    attachmentCount: 0,
  });
});

it("gives the image back to a custom answer restored with undo, which keeps its thread chip", async () => {
  using _timers = fakeTimers();
  const environmentId = EnvironmentId.make("restored-attachments-environment");
  const projection = questionProjection(threadRef.threadId, ["restored"]);
  const threadDraft = { environmentId, threadId: projection.thread.id };
  const questionDraft = questionAttachmentDraftId(
    environmentId,
    projection.thread.id,
    "restored",
    "question-0",
  );
  const reference = threadContextRecord(
    { environmentId, threadId: ThreadId.make("reference-thread") },
    "Reference work",
  );
  const answer = `Like ${formatInlineContextReference(threadContextReference(reference))}`;
  await using _screen = await render(
    <PendingRequestsProbe environmentId={environmentId} projection={projection} />,
  );
  const store = useComposerDraftStore.getState();
  await act(() => requests.onChangeActivePendingUserInputCustomAnswer("question-0", answer));
  store.setThreadContexts(questionDraft, [reference]);
  store.addImages(questionDraft, [
    {
      type: "image",
      id: "shade",
      name: "shade.png",
      mimeType: "image/png",
      sizeBytes: 5,
      previewUrl: "blob:shade",
      file: new File(["shade"], "shade.png", { type: "image/png" }),
    },
  ]);

  await act(() => requests.onSelectActivePendingUserInputOption("question-0", "Incremental"));
  expect(store.getComposerDraft(threadDraft)?.images).toHaveLength(1);
  await act(() => requests.onChangeActivePendingUserInputCustomAnswer("question-0", answer));

  expect(store.getComposerDraft(threadDraft)?.images ?? []).toEqual([]);
  expect(store.getComposerDraft(questionDraft)).toMatchObject({
    images: [expect.objectContaining({ id: "shade", previewUrl: "blob:shade" })],
    threadContexts: [reference],
  });
});
