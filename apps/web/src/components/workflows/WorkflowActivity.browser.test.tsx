import {
  MessageId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadShell,
  type WorkflowInspection,
  type WorkflowRun,
  type WorkflowStep,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { fakeTimers } from "../../../test/render";
import {
  answerRpc,
  ENVIRONMENT_ID,
  openWorkflowApp,
  PROJECT_ID,
  type FakeThread,
} from "../../../test/workflowApp";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const NOW = new Date("2026-01-01T00:45:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const instant = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const run: WorkflowRun = {
  runId: "run-1",
  workflow: "release",
  version: 1,
  title: "Release",
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(0),
  endedAt: null,
};

const activeAgentRun = (
  runQuietMinutes: number,
  stepQuietMinutes: number,
  thread?: { readonly threadId: string; readonly environmentId: string | null },
): WorkflowRun => ({
  ...run,
  status: "running",
  startedAt: ago(Math.max(runQuietMinutes, stepQuietMinutes)),
  updatedAt: ago(runQuietMinutes),
  progress: {
    done: 0,
    failed: 0,
    step: {
      name: "write",
      kind: "agent",
      status: "running",
      startedAt: ago(stepQuietMinutes),
      ...(thread === undefined ? {} : { thread }),
    },
  },
});

const step = (name: string, overrides: Partial<WorkflowStep> = {}): WorkflowStep => ({
  name,
  kind: "step",
  status: "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: at(0),
  endedAt: at(2),
  ...overrides,
});

const steps: ReadonlyArray<WorkflowStep> = [
  step("research", {
    kind: "agent",
    threadId: "research-thread",
    startedAt: at(0),
    endedAt: at(2),
  }),
  step("review", {
    kind: "agent",
    status: "failed",
    attempts: 3,
    detail: "Lint failed",
    threadId: "review-thread",
    startedAt: at(3),
    endedAt: at(4),
  }),
  step("write", {
    kind: "agent",
    status: "running",
    attempts: 2,
    endedAt: null,
    threadId: "write-thread",
    startedAt: at(2),
  }),
  step("verify", {
    kind: "agent",
    status: "running",
    endedAt: null,
    threadId: "verify-thread",
    startedAt: at(2),
  }),
  step("deploy", {
    kind: "queue",
    status: "running",
    ahead: 4,
    endedAt: null,
    startedAt: at(2),
  }),
];

const inspection: WorkflowInspection = {
  origin: "workflow",
  phases: ["plan", "ship"],
  stepPhases: {
    research: "plan",
    review: "plan",
    write: "ship",
    verify: "ship",
    deploy: "ship",
  },
  logs: [],
  agentUsage: [
    {
      step: "write",
      model: "gpt-5",
      turns: [
        {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 1000,
          outputTokens: 200,
          costUsd: 0.0123,
          hasSubagents: false,
        },
      ],
    },
    {
      step: "review",
      model: "claude-sonnet-4-5",
      turns: [
        {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 2000,
          outputTokens: 1000,
          hasSubagents: false,
        },
      ],
    },
  ],
};

const writeThreadId = ThreadId.make("write-thread");
const verifyThreadId = ThreadId.make("verify-thread");
const modelSelection = { instanceId: ProviderInstanceId.make("instance-1"), model: "gpt-5" };

const writeThread: FakeThread = {
  id: writeThreadId,
  title: "Write thread",
  modelSelection,
  runs: [
    {
      id: RunId.make("write-run-1"),
      threadId: writeThreadId,
      ordinal: 1,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("write-user-1"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "running",
      requestedAt: instant,
      startedAt: instant,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    },
  ],
  items: [
    {
      id: TurnItemId.make("write-item-1"),
      threadId: writeThreadId,
      runId: RunId.make("write-run-1"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "running",
      title: null,
      startedAt: instant,
      completedAt: null,
      updatedAt: instant,
      type: "file_change",
      fileName: "src/app.ts",
      operation: "edit",
      changes: [
        { operation: "edit", path: "src/app.ts" },
        { operation: "create", path: "src/new.ts" },
      ],
    },
  ],
  providerTurns: [
    {
      id: ProviderTurnId.make("write-provider-turn-1"),
      providerThreadId: ProviderThreadId.make("write-provider-thread-1"),
      nodeId: NodeId.make("write-node-1"),
      runAttemptId: null,
      nativeTurnRef: null,
      ordinal: 1,
      status: "running",
      startedAt: instant,
      completedAt: null,
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.0123,
        hasSubagents: false,
      },
    },
  ],
};

const liveShell = (
  id: ThreadId,
  title: string,
  pendingApproval: boolean,
  shellModelSelection: OrchestrationV2ThreadShell["modelSelection"] = modelSelection,
  updatedAt: OrchestrationV2ThreadShell["updatedAt"] = instant,
): OrchestrationV2ThreadShell => ({
  id,
  projectId: PROJECT_ID,
  title,
  providerInstanceId: shellModelSelection.instanceId,
  modelSelection: shellModelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: "main",
  worktreePath: null,
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: id,
  },
  forkedFrom: null,
  activeProviderThreadId: null,
  latestRunId: RunId.make(`${id}-run`),
  activeRunId: RunId.make(`${id}-run`),
  status: "running",
  pendingRuntimeRequest: pendingApproval
    ? {
        id: RuntimeRequestId.make(`${id}-approval`),
        kind: "permission",
        createdAt: instant,
      }
    : null,
  latestVisibleMessage: null,
  latestUserMessageAt: instant,
  hasActionableProposedPlan: false,
  pendingBackgroundTasks: [],
  itemCount: 1,
  visibleItemCount: 1,
  createdAt: instant,
  updatedAt,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: instant,
  deletedAt: null,
  createdBy: "user",
  creationSource: "web",
});

const renderProject: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "render",
  workspaceRoot: "/workspace/render",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const shellSnapshot = (
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  sequence = 1,
): OrchestrationV2ShellStreamItem => ({
  kind: "snapshot",
  snapshot: {
    schemaVersion: 1,
    snapshotSequence: sequence,
    projects: [renderProject],
    threads,
    archivedThreads: [],
  },
});
const shellSynchronized: OrchestrationV2ShellStreamItem = { kind: "synchronized" };

const shellStream = (
  selectionFor: (id: ThreadId) => OrchestrationV2ThreadShell["modelSelection"] = () =>
    modelSelection,
): Stream.Stream<OrchestrationV2ShellStreamItem> =>
  Stream.make(
    shellSnapshot([
      liveShell(writeThreadId, "Write thread", false, selectionFor(writeThreadId)),
      liveShell(verifyThreadId, "Verify thread", true, selectionFor(verifyThreadId)),
    ]),
    shellSynchronized,
  ).pipe(Stream.concat(Stream.never));

const updatingShellStream = (initial: ReadonlyArray<OrchestrationV2ShellStreamItem>) => {
  const queues = new Set<Queue.Queue<OrchestrationV2ShellStreamItem>>();
  const stream = Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<OrchestrationV2ShellStreamItem>();
      yield* Queue.offerAll(queue, initial);
      queues.add(queue);
      yield* Effect.addFinalizer(() => Effect.sync(() => queues.delete(queue)));
      return Stream.fromQueue(queue);
    }),
  );
  return {
    stream,
    send: (item: OrchestrationV2ShellStreamItem) => {
      for (const queue of queues) Effect.runSync(Queue.offer(queue, item));
    },
  };
};

const priceOverrides = {
  usagePriceOverrides: {
    "claude-sonnet-4-5": {
      inputCostPerMillionTokens: 1,
      outputCostPerMillionTokens: 2,
    },
  },
};

describe("WorkflowActivity", () => {
  it("shows attributable usage per agent and for the run, with live operations in the overview", async () => {
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => shellStream());
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [run], questions: [] },
      detail: () => ({ run, steps, references: [] }),
      studio: (input) => (input.action === "inspect" ? { inspection } : {}),
      threads: [writeThread],
      settings: priceOverrides,
    });
    const { screen } = app;

    await expect.element(screen.getByText("Phase activity")).toBeVisible();
    await expect.element(screen.getByText("1 of 5")).toBeVisible();
    await expect.element(screen.getByText("Lint failed").first()).toBeVisible();
    await expect.element(screen.getByText("Queued · 4 ahead").first()).toBeVisible();
    await expect.element(screen.getByText("2 agents running in parallel")).toBeVisible();
    await expect.element(screen.getByText("GPT-5").first()).toBeVisible();
    await expect.element(screen.getByText("Model unknown").first()).toBeVisible();
    await expect.element(screen.getByText("Waiting for your approval").first()).toBeVisible();

    const overview = screen.getByRole("region", { name: "Live agent overview" });
    await expect.element(overview.getByText("Editing", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("src/app.ts", { exact: true })).toBeVisible();

    const runUsage = screen.getByRole("region", { name: "Run usage" });
    await expect.element(runUsage.getByText("Run usage", { exact: true })).toBeVisible();
    await expect
      .element(runUsage.getByText("Claude Sonnet 4.5, GPT-5", { exact: true }))
      .toBeVisible();
    await expect.element(runUsage.getByText("4.2K", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("≈$0.0163", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("Estimated", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("Partial", { exact: true })).toBeVisible();
    await expect
      .element(runUsage.getByText("2 of 4 agents reported", { exact: true }))
      .toBeVisible();

    const activity = screen.getByRole("region", { name: "Phase activity" });
    const writeToggle = activity.getByRole("button", { name: /^write\b/ });
    await expect.element(writeToggle.getByText("GPT-5", { exact: true })).toBeVisible();
    await expect.element(writeToggle.getByText("1.2K", { exact: true })).toBeVisible();
    await expect.element(writeToggle.getByText("$0.0123", { exact: true })).toBeVisible();

    const reviewToggle = activity.getByRole("button", { name: /^review\b/ });
    await expect
      .element(reviewToggle.getByText("Claude Sonnet 4.5", { exact: true }))
      .toBeVisible();
    await expect.element(reviewToggle.getByText("3K", { exact: true })).toBeVisible();
    await expect.element(reviewToggle.getByText("≈$0.004", { exact: true })).toBeVisible();
    await expect.element(reviewToggle.getByText("Estimated", { exact: true })).toBeVisible();

    const verifyToggle = activity.getByRole("button", { name: /^verify\b/ });
    await expect.element(verifyToggle.getByText("Model unknown", { exact: true })).toBeVisible();
    await expect.element(verifyToggle.getByText("Unknown", { exact: true }).first()).toBeVisible();

    await expect.element(writeToggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(writeToggle);
    await expect.element(writeToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Editing", { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByText("src/app.ts", { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByText("src/new.ts", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Step usage", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Thread total", { exact: true })).toBeVisible();
    await expect
      .element(
        screen.getByText("All activity in this thread, including other workflow steps.", {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(screen.getByText("1.2K", { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByText("$0.0123", { exact: true }).first()).toBeVisible();
    await expect
      .element(screen.getByText("Usage unknown", { exact: true }))
      .not.toBeInTheDocument();

    await userEvent.click(verifyToggle);
    await expect
      .element(screen.getByText("Thread details are not available yet.", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByText("This step did not report its own usage.", { exact: true }))
      .toBeVisible();
    await expect.element(verifyToggle.getByText("Unknown", { exact: true }).first()).toBeVisible();
    await expect
      .element(verifyToggle.getByText("Waiting for your approval", { exact: true }))
      .toBeVisible();

    await userEvent.click(overview.getByTitle("Open thread for write"));
    const linked = screen.getByRole("region", { name: "Linked item" });
    await expect.element(linked).toBeVisible();
    await expect
      .element(linked.getByRole("textbox", { name: "Message Write thread" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Back to run/ })).toBeVisible();
  });

  it("keeps attributable usage and live operations readable on a phone", async () => {
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => shellStream());
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [run], questions: [] },
      detail: () => ({ run, steps, references: [] }),
      studio: (input) => (input.action === "inspect" ? { inspection } : {}),
      threads: [writeThread],
      width: 390,
      height: 844,
    });
    const { screen } = app;

    const runUsage = screen.getByRole("region", { name: "Run usage" });
    await expect.element(runUsage.getByText("4.2K", { exact: true })).toBeVisible();

    const activity = screen.getByRole("region", { name: "Phase activity" });
    const writeToggle = activity.getByRole("button", { name: /^write\b/ });
    await expect.element(writeToggle.getByText("1.2K", { exact: true })).toBeVisible();
    await expect.element(writeToggle.getByText("$0.0123", { exact: true })).toBeVisible();

    const overview = screen.getByRole("region", { name: "Live agent overview" });
    await expect
      .element(overview.getByText("2 agents running in parallel", { exact: true }))
      .toBeVisible();
    await expect.element(overview.getByText("Editing", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("src/app.ts", { exact: true })).toBeVisible();
  });

  it("shows Cox model names on a phone", async () => {
    const deepseek = "cox/deepseek-v4.1-flash~82538bff7a";
    const astra = "cox/gpt-6.3-astra~642f5fba95";
    const selection = (model: string) => ({
      instanceId: modelSelection.instanceId,
      model,
    });
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
      shellStream((id) => selection(id === writeThreadId ? deepseek : astra)),
    );
    const coxInspection: WorkflowInspection = {
      ...inspection,
      agentUsage: [
        {
          step: "review",
          model: astra,
          turns: [
            {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 2000,
              outputTokens: 1000,
              hasSubagents: false,
            },
          ],
        },
        {
          step: "write",
          model: deepseek,
          turns: [
            {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 1000,
              outputTokens: 200,
              hasSubagents: false,
            },
          ],
        },
      ],
    };
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [run], questions: [] },
      detail: () => ({ run, steps, references: [] }),
      studio: (input) => (input.action === "inspect" ? { inspection: coxInspection } : {}),
      threads: [writeThread],
      settings: {
        usagePriceOverrides: {
          [deepseek]: {
            inputCostPerMillionTokens: 1,
            outputCostPerMillionTokens: 2,
          },
        },
      },
      width: 390,
      height: 844,
    });
    const { screen } = app;

    const runUsage = screen.getByRole("region", { name: "Run usage" });
    await expect
      .element(runUsage.getByText("GPT-6.3 Astra, DeepSeek V4.1 Flash", { exact: true }))
      .toBeVisible();

    const activity = screen.getByRole("region", { name: "Phase activity" });
    const writeToggle = activity.getByRole("button", { name: /^write\b/ });
    await expect
      .element(writeToggle.getByText("DeepSeek V4.1 Flash", { exact: true }))
      .toBeVisible();
    await expect.element(writeToggle.getByText("≈$0.0014", { exact: true })).toBeVisible();
    await expect.element(writeToggle.getByText("Estimated", { exact: true })).toBeVisible();
    const reviewToggle = activity.getByRole("button", { name: /^review\b/ });
    await expect.element(reviewToggle.getByText("GPT-6.3 Astra", { exact: true })).toBeVisible();

    const overview = screen.getByRole("region", { name: "Live agent overview" });
    await expect.element(overview.getByText("DeepSeek V4.1 Flash", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("GPT-6.3 Astra", { exact: true })).toBeVisible();

    const timeline = screen.getByRole("navigation", { name: "Steps so far" });
    const writeTimeline = timeline.getByRole("button", { name: /^write\b/ });
    await expect
      .element(writeTimeline.getByText("DeepSeek V4.1 Flash", { exact: true }))
      .toBeVisible();
    const verifyTimeline = timeline.getByRole("button", { name: /^verify\b/ });
    await expect.element(verifyTimeline.getByText("GPT-6.3 Astra", { exact: true })).toBeVisible();

    const detail = screen.getByRole("region", { name: "What happened" });
    await userEvent.click(writeTimeline);
    await expect.element(writeTimeline).toHaveAttribute("aria-current", "true");
    await expect.element(detail.getByText(/^DeepSeek V4\.1 Flash/u)).toBeVisible();
    await userEvent.click(verifyTimeline);
    await expect.element(verifyTimeline).toHaveAttribute("aria-current", "true");
    await expect.element(detail.getByText(/^GPT-6\.3 Astra/u)).toBeVisible();

    expect(screen.container.textContent).not.toContain(deepseek);
    expect(screen.container.textContent).not.toContain(astra);
  });
});

describe("WorkflowInbox run progress", () => {
  it("leaves an old active agent unstalled while its thread reports recent activity", async () => {
    using _timers = fakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const active = activeAgentRun(45, 45, { threadId: writeThreadId, environmentId: null });
    const recentShell = liveShell(
      writeThreadId,
      "Write thread",
      false,
      modelSelection,
      DateTime.makeUnsafe(ago(2)),
    );
    using _shells = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.subscribeShell,
      () => updatingShellStream([shellSnapshot([recentShell]), shellSynchronized]).stream,
    );
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}`,
      snapshot: { workflows: [], runs: [active], questions: [] },
      threads: [writeThread],
    });
    const row = app.screen
      .getByRole("listbox", { name: "Runs" })
      .getByRole("option", { name: /Release/u });
    await expect.element(row.getByText("write", { exact: true })).toBeVisible();
    await expect.element(row.getByText(/may be stalled/u)).not.toBeInTheDocument();
  });

  it("warns once a bound agent thread goes quiet and clears on later shell activity", async () => {
    using _timers = fakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const active = activeAgentRun(45, 45, { threadId: writeThreadId, environmentId: null });
    const quietShell = liveShell(
      writeThreadId,
      "Write thread",
      false,
      modelSelection,
      DateTime.makeUnsafe(ago(20)),
    );
    const shells = updatingShellStream([shellSnapshot([quietShell]), shellSynchronized]);
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => shells.stream);
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}`,
      snapshot: { workflows: [], runs: [active], questions: [] },
      threads: [writeThread],
    });
    const row = app.screen
      .getByRole("listbox", { name: "Runs" })
      .getByRole("option", { name: /Release/u });
    await expect.element(row.getByText(/may be stalled/u)).toBeVisible();

    shells.send({
      kind: "thread.updated",
      sequence: 2,
      location: "active",
      thread: { ...quietShell, updatedAt: DateTime.makeUnsafe(ago(1)) },
    });
    await expect.element(row.getByText(/may be stalled/u)).not.toBeInTheDocument();
    await expect.element(row.getByText("write", { exact: true })).toBeVisible();
  });

  it("does not warn while the agent is waiting on approval", async () => {
    using _timers = fakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const active = activeAgentRun(60, 60, { threadId: writeThreadId, environmentId: null });
    const approvalShell = liveShell(
      writeThreadId,
      "Write thread",
      true,
      modelSelection,
      DateTime.makeUnsafe(ago(30)),
    );
    using _shells = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.subscribeShell,
      () => updatingShellStream([shellSnapshot([approvalShell]), shellSynchronized]).stream,
    );
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}`,
      snapshot: { workflows: [], runs: [active], questions: [] },
      threads: [writeThread],
    });
    const row = app.screen
      .getByRole("listbox", { name: "Runs" })
      .getByRole("option", { name: /Release/u });
    await expect.element(row.getByText("Release", { exact: true })).toBeVisible();
    await expect.element(row.getByText(/may be stalled/u)).not.toBeInTheDocument();
  });

  it("keeps the timestamp fallback for a step with no bound thread", async () => {
    using _timers = fakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const active = activeAgentRun(45, 45);
    const recentShell = liveShell(
      writeThreadId,
      "Write thread",
      false,
      modelSelection,
      DateTime.makeUnsafe(ago(2)),
    );
    using _shells = answerRpc(
      ORCHESTRATION_V2_WS_METHODS.subscribeShell,
      () => updatingShellStream([shellSnapshot([recentShell]), shellSynchronized]).stream,
    );
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}`,
      snapshot: { workflows: [], runs: [active], questions: [] },
      threads: [writeThread],
    });
    const row = app.screen
      .getByRole("listbox", { name: "Runs" })
      .getByRole("option", { name: /Release/u });
    await expect.element(row.getByText(/may be stalled/u)).toBeVisible();
  });
});
