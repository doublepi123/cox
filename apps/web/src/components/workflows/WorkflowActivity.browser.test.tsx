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

const usageRun: WorkflowRun = {
  ...run,
  runId: "run-usage",
  workflow: "audit",
  title: "Usage audit",
  status: "cancelled",
  startedAt: at(0),
  updatedAt: at(10),
  endedAt: at(10),
};

const usageSteps: ReadonlyArray<WorkflowStep> = [
  step("draft", { kind: "agent", startedAt: at(0), endedAt: at(4) }),
  step("review", { kind: "agent", startedAt: at(4), endedAt: at(6) }),
  step("finalize", {
    kind: "agent",
    status: "failed",
    detail: "Interrupted",
    startedAt: at(6),
    endedAt: at(8),
  }),
  step("scope", { kind: "agent", startedAt: at(8), endedAt: at(9) }),
];

const usageInspection: WorkflowInspection = {
  origin: "workflow",
  phases: [],
  logs: [],
  agentUsage: [
    {
      step: "draft",
      model: "claude-sonnet-4-5",
      turns: [
        {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 1_000_000,
          cachedInputTokens: 400_000,
          cacheCreationTokens: 100_000,
          outputTokens: 100_000,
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
          inputTokens: 300_000,
          cachedInputTokens: 200_000,
          outputTokens: 50_000,
          hasSubagents: false,
        },
      ],
    },
    {
      step: "finalize",
      model: "claude-sonnet-4-5",
      turns: [
        {
          usageScope: "main_agent",
          usageStatus: "partial",
          inputTokens: 200_000,
          cachedInputTokens: 100_000,
          outputTokens: 0,
          hasSubagents: false,
        },
      ],
    },
    {
      step: "scope",
      model: "gpt-5",
      turns: [
        {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 500_000,
          cachedInputTokens: 400_000,
          outputTokens: 100_000,
          hasSubagents: false,
        },
      ],
    },
  ],
};

const usageSettings = {
  usagePriceOverrides: {
    "claude-sonnet-4-5": {
      inputCostPerMillionTokens: 1,
      outputCostPerMillionTokens: 2,
      cacheReadCostPerMillionTokens: 0.5,
      cacheWriteCostPerMillionTokens: 1,
    },
  },
};

describe("WorkflowActivity", () => {
  it("does not count four pending approvals as four agents making progress", async () => {
    const workers = Array.from({ length: 4 }, (_, i) =>
      liveShell(ThreadId.make(`work-${i + 1}`), `Work ${i + 1}`, true),
    );
    const shell = updatingShellStream([shellSnapshot(workers), shellSynchronized]);
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => shell.stream);
    const waiting = { ...run, status: "waiting" as const };
    const tasks = workers.map((worker) =>
      step(worker.id, { kind: "agent", threadId: worker.id, status: "running", endedAt: null }),
    );
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [waiting], questions: [] },
      detail: () => ({ run: waiting, steps: tasks, references: [] }),
    });
    const overview = app.screen.getByRole("region", { name: "Live agent overview" });
    await expect.element(overview.getByText("4 awaiting approval", { exact: true })).toBeVisible();
    expect(overview.getByText(/running in parallel/).query()).toBeNull();
    await expect
      .element(app.screen.getByRole("progressbar", { name: "Run progress" }))
      .toHaveAttribute("aria-valuetext", "0 of 4 steps finished · 4 awaiting approval");
    shell.send(
      shellSnapshot(
        workers.map((worker) => ({ ...worker, pendingRuntimeRequest: null })),
        2,
      ),
    );
    await expect.element(overview.getByText("4 agents running in parallel")).toBeVisible();
    expect(overview.getByText("4 awaiting approval").query()).toBeNull();
  });

  it("keeps queued steps and approvals out of active execution counts", async () => {
    const workers = Array.from({ length: 3 }, (_, i) =>
      liveShell(ThreadId.make(`work-${i + 1}`), `Work ${i + 1}`, true),
    );
    const stale = liveShell(ThreadId.make("stale-worker"), "Stale worker", true);
    const shell = updatingShellStream([shellSnapshot([...workers, stale]), shellSynchronized]);
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => shell.stream);
    const waiting = { ...run, status: "waiting" as const };
    const tasks = [
      step("already-finished", { kind: "agent", threadId: stale.id }),
      ...Array.from({ length: 10 }, (_, i) => step(`finished-${i + 1}`)),
      ...Array.from({ length: 5 }, (_, i) =>
        step(`role-queue-${i + 1}`, {
          kind: "queue",
          status: "running",
          endedAt: null,
          startedAt: at(2),
        }),
      ),
      ...workers.map((worker) =>
        step(worker.id, {
          kind: "agent",
          threadId: worker.id,
          status: "running",
          endedAt: null,
        }),
      ),
    ];
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [waiting], questions: [] },
      detail: () => ({ run: waiting, steps: tasks, references: [] }),
    });
    const overview = app.screen.getByRole("region", { name: "Live agent overview" });
    const progress = app.screen.getByRole("progressbar", { name: "Run progress" });
    await expect
      .element(progress)
      .toHaveAttribute(
        "aria-valuetext",
        "11 of 19 steps finished · 3 awaiting approval · 5 steps queued",
      );
    await expect.element(progress).toHaveAttribute("aria-valuenow", "11");
    await expect.element(progress).toHaveAttribute("aria-valuemax", "19");
    const widths = Array.from(
      progress.element().querySelectorAll<HTMLElement>(":scope > span"),
      (segment) => Number.parseFloat(segment.style.width),
    );
    expect(widths[0]).toBeCloseTo((11 / 19) * 100, 4);
    expect(widths[1]).toBeCloseTo((3 / 19) * 100, 4);
    expect(widths[2]).toBeCloseTo((5 / 19) * 100, 4);
    await expect.element(overview.getByText("3 awaiting approval", { exact: true })).toBeVisible();
    expect(overview.getByText(/agents? running/).query()).toBeNull();
    const activity = app.screen.getByRole("region", { name: "Phase activity" });
    const metricValue = (label: string) =>
      Array.from(activity.element().querySelectorAll("dt")).find(
        (term) => term.textContent === label,
      )?.nextElementSibling?.textContent;
    expect(metricValue("Running")).toBe("0");
    expect(metricValue("Queued")).toBe("5");
    const header = app.screen
      .getByRole("article", { name: run.title })
      .element()
      .querySelector("header");
    expect(header?.textContent).toContain("Awaiting approval");
    const timeline = app.screen.getByRole("region", { name: "Steps", exact: true });
    await expect.element(timeline.getByText("3 awaiting approval", { exact: true })).toBeVisible();
    await expect.element(timeline.getByText("5 steps queued", { exact: true })).toBeVisible();
    expect(timeline.getByText("3 running", { exact: true }).query()).toBeNull();

    shell.send(
      shellSnapshot(
        [...workers.map((worker) => ({ ...worker, pendingRuntimeRequest: null })), stale],
        2,
      ),
    );
    await expect
      .element(progress)
      .toHaveAttribute("aria-valuetext", "11 of 19 steps finished · 5 steps queued · 3 running");
    await expect.element(overview.getByText("3 agents running in parallel")).toBeVisible();
    expect(header?.textContent).not.toContain("Awaiting approval");
    await expect.element(timeline.getByText("3 running", { exact: true })).toBeVisible();
    expect(timeline.getByText("3 awaiting approval", { exact: true }).query()).toBeNull();
  });

  it("keeps queued and waiting agents visible while updating their counts", async () => {
    const working = liveShell(writeThreadId, "Write thread", false);
    const queued = {
      ...liveShell(verifyThreadId, "Verify thread", false),
      status: "queued" as const,
    };
    const waitingAgent = {
      ...liveShell(ThreadId.make("waiting-thread"), "Waiting thread", false),
      status: "waiting" as const,
    };
    const stale = {
      ...liveShell(ThreadId.make("stale-queued"), "Stale queued", true),
      status: "queued" as const,
    };
    const agents = [working, queued, waitingAgent];
    const shell = updatingShellStream([shellSnapshot([...agents, stale]), shellSynchronized]);
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => shell.stream);
    const tasks = [
      step("finished", { kind: "agent", threadId: stale.id }),
      step("write", {
        kind: "agent",
        threadId: working.id,
        status: "running",
        endedAt: null,
      }),
      step("verify", {
        kind: "agent",
        threadId: queued.id,
        status: "running",
        endedAt: null,
      }),
      step("wait-for-user", {
        kind: "agent",
        threadId: waitingAgent.id,
        status: "running",
        endedAt: null,
      }),
      step("role-queue", { kind: "queue", status: "running", endedAt: null }),
      step("wait-for-dependency", { kind: "wait", status: "running", endedAt: null }),
    ];
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${run.runId}`,
      snapshot: { workflows: [], runs: [run], questions: [] },
      detail: () => ({ run, steps: tasks, references: [] }),
    });
    const progress = app.screen.getByRole("progressbar", { name: "Run progress" });
    const overview = app.screen.getByRole("region", { name: "Live agent overview" });
    await expect
      .element(progress)
      .toHaveAttribute(
        "aria-valuetext",
        "1 of 6 steps finished · 2 steps queued · 2 steps waiting · 1 running",
      );
    await expect.element(overview.getByText("1 agent running", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("1 agent queued", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("1 agent waiting", { exact: true })).toBeVisible();
    await expect.element(overview.getByTitle("Open thread for verify")).toBeVisible();
    await expect.element(overview.getByTitle("Open thread for wait-for-user")).toBeVisible();
    expect(overview.getByText("4 agents running in parallel").query()).toBeNull();

    shell.send(
      shellSnapshot(
        agents.map((agent) => ({ ...agent, status: "running" as const })),
        2,
      ),
    );
    await expect
      .element(progress)
      .toHaveAttribute(
        "aria-valuetext",
        "1 of 6 steps finished · 1 step queued · 1 step waiting · 3 running",
      );
    await expect.element(overview.getByText("3 agents running in parallel")).toBeVisible();
    expect(overview.getByText("1 agent queued").query()).toBeNull();
    expect(overview.getByText("1 agent waiting").query()).toBeNull();
  });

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
    await expect.element(screen.getByText("1 agent running", { exact: true })).toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Live agent overview" })
          .getByText("1 awaiting approval", { exact: true }),
      )
      .toBeVisible();
    await expect.element(screen.getByText("GPT-5").first()).toBeVisible();
    await expect.element(screen.getByText("Model unknown").first()).toBeVisible();
    await expect.element(screen.getByText("Waiting for your approval").first()).toBeVisible();

    const overview = screen.getByRole("region", { name: "Live agent overview" });
    await expect.element(overview.getByText("Editing", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("src/app.ts", { exact: true })).toBeVisible();

    const runUsage = screen.getByRole("region", { name: "Run usage" });
    await expect.element(runUsage.getByText("Run usage", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("Total tokens", { exact: true }).first()).toBeVisible();
    await expect.element(runUsage.getByText("4.2K", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("4,200", { exact: true })).toBeVisible();
    await expect
      .element(runUsage.getByText("Configured estimate", { exact: true }).first())
      .toBeVisible();
    await expect.element(runUsage.getByText("$0.004", { exact: true }).first()).toBeVisible();
    await expect.element(runUsage.getByText("Not a bill", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("Partial", { exact: true }).first()).toBeVisible();
    await expect
      .element(runUsage.getByText("Agent reported", { exact: true }).first())
      .toBeVisible();
    await expect.element(runUsage.getByText("$0.0123", { exact: true }).first()).toBeVisible();
    await expect.element(runUsage.getByText("Not reported", { exact: true }).first()).toBeVisible();
    await expect
      .element(runUsage.getByText("Claude Sonnet 4.5", { exact: true }).first())
      .toBeVisible();
    await expect.element(runUsage.getByText("GPT-5", { exact: true }).first()).toBeVisible();
    await expect.element(runUsage.getByText(/Only priced usage is included\./u)).toBeVisible();
    await expect
      .element(runUsage.getByText("2 of 4 agents reported", { exact: true }))
      .toBeVisible();
    await expect.element(runUsage.getByText("$0.0163", { exact: true })).not.toBeInTheDocument();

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
    await expect.element(overview.getByText("1 agent running", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("1 awaiting approval", { exact: true })).toBeVisible();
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
      .element(runUsage.getByText("GPT-6.3 Astra", { exact: true }).first())
      .toBeVisible();
    await expect
      .element(runUsage.getByText("DeepSeek V4.1 Flash", { exact: true }).first())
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

  it("separates configured estimates from agent reports and expands model steps", async () => {
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => shellStream());
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${usageRun.runId}`,
      snapshot: { workflows: [], runs: [usageRun], questions: [] },
      detail: () => ({ run: usageRun, steps: usageSteps, references: [] }),
      studio: (input) => (input.action === "inspect" ? { inspection: usageInspection } : {}),
      settings: usageSettings,
    });
    const { screen } = app;
    const runUsage = screen.getByRole("region", { name: "Run usage" });

    const allTokens = runUsage.getByRole("button", { name: "All tokens" });
    const withoutCache = runUsage.getByRole("button", { name: "Exclude cache reads" });
    await expect.element(allTokens).toHaveAttribute("aria-pressed", "true");
    await expect.element(withoutCache).toHaveAttribute("aria-pressed", "false");

    await expect.element(runUsage.getByText("Run usage", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("Total tokens", { exact: true }).first()).toBeVisible();
    await expect.element(runUsage.getByText("2.25M", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("2,250,000", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("Cache hit rate", { exact: true })).toBeVisible();
    await expect
      .element(runUsage.getByText("Configured estimate", { exact: true }).first())
      .toBeVisible();
    await expect.element(runUsage.getByText("$1.45", { exact: true }).first()).toBeVisible();
    await expect.element(runUsage.getByText("Not a bill", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("Partial", { exact: true }).first()).toBeVisible();

    const claudeModel = runUsage.getByRole("button", { name: /Claude Sonnet 4\.5/u });
    const gptModel = runUsage.getByRole("button", { name: /GPT-5/u });
    await expect.element(claudeModel.getByText("Claude Sonnet 4.5", { exact: true })).toBeVisible();
    await expect.element(gptModel.getByText("GPT-5", { exact: true })).toBeVisible();
    await expect.element(claudeModel.getByText(/3 steps/u)).toBeVisible();
    await expect.element(gptModel.getByText(/1 step/u)).toBeVisible();
    await expect.element(claudeModel.getByText("1.65M", { exact: true })).toBeVisible();
    await expect.element(claudeModel.getByText("1,650,000", { exact: true })).toBeVisible();
    await expect.element(gptModel.getByText("600K", { exact: true })).toBeVisible();
    await expect.element(gptModel.getByText("600,000", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("Unknown", { exact: true }).first()).toBeVisible();
    await expect.element(runUsage.getByText("Not reported", { exact: true }).first()).toBeVisible();
    await expect
      .element(runUsage.getByText("finalize: cancelled with incomplete usage.", { exact: true }))
      .toBeVisible();
    await expect
      .element(runUsage.getByText("scope: estimate unavailable.", { exact: true }))
      .toBeVisible();
    await expect.element(runUsage.getByText(/Only priced usage is included\./u)).toBeVisible();

    const draftRow = runUsage.getByRole("row", { name: /draft/u });
    const reviewRow = runUsage.getByRole("row", { name: /review/u });
    const finalizeRow = runUsage.getByRole("row", { name: /finalize/u });
    const scopeRow = runUsage.getByRole("row", { name: /scope/u });
    await expect.element(runUsage.getByText("draft", { exact: true })).not.toBeInTheDocument();
    await userEvent.click(claudeModel);
    await expect.element(draftRow).toBeVisible();
    await expect.element(reviewRow).toBeVisible();
    await expect.element(finalizeRow).toBeVisible();
    await expect.element(draftRow.getByText("1,100,000", { exact: true })).toBeVisible();
    await expect.element(reviewRow.getByText("350,000", { exact: true })).toBeVisible();
    await expect
      .element(reviewRow.getByRole("cell", { name: "200,000", exact: true }))
      .toBeVisible();
    await expect
      .element(finalizeRow.getByRole("cell", { name: "200,000", exact: true }))
      .toBeVisible();
    await expect.element(runUsage.getByText("scope", { exact: true })).not.toBeInTheDocument();

    await userEvent.click(gptModel);
    await expect.element(scopeRow).toBeVisible();
    await expect.element(scopeRow.getByText("600,000", { exact: true })).toBeVisible();

    await userEvent.click(withoutCache);
    await expect.element(withoutCache).toHaveAttribute("aria-pressed", "true");
    await expect.element(allTokens).toHaveAttribute("aria-pressed", "false");
    await expect.element(runUsage.getByText("1.15M", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("1,150,000", { exact: true })).toBeVisible();
    await expect.element(claudeModel.getByText("950K", { exact: true })).toBeVisible();
    await expect.element(claudeModel.getByText("950,000", { exact: true })).toBeVisible();
    await expect.element(gptModel.getByText("200K", { exact: true })).toBeVisible();
    await expect.element(gptModel.getByText("200,000", { exact: true })).toBeVisible();
    await expect.element(draftRow.getByText("700,000", { exact: true })).toBeVisible();
    await expect.element(reviewRow.getByText("150,000", { exact: true })).toBeVisible();
    await expect
      .element(reviewRow.getByRole("cell", { name: "200,000", exact: true }))
      .toBeVisible();
    await expect
      .element(scopeRow.getByRole("cell", { name: "200,000", exact: true }))
      .toBeVisible();
    await expect.element(runUsage.getByText("$1.45", { exact: true }).first()).toBeVisible();
    await expect
      .element(runUsage.getByText(/Excluding cache reads does not change cost\./u))
      .toBeVisible();
    await expect.element(runUsage.getByText("2.25M", { exact: true })).not.toBeInTheDocument();
  });

  it("keeps run usage totals and expanded steps readable on a phone", async () => {
    using _shells = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => shellStream());
    await using app = await openWorkflowApp({
      route: `/workflows?env=${ENVIRONMENT_ID}&run=${usageRun.runId}`,
      snapshot: { workflows: [], runs: [usageRun], questions: [] },
      detail: () => ({ run: usageRun, steps: usageSteps, references: [] }),
      studio: (input) => (input.action === "inspect" ? { inspection: usageInspection } : {}),
      settings: usageSettings,
      width: 390,
      height: 844,
    });
    const { screen } = app;
    const runUsage = screen.getByRole("region", { name: "Run usage" });

    await expect.element(runUsage.getByText("2.25M", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("2,250,000", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("1,650,000", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("600,000", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("$1.45", { exact: true }).first()).toBeVisible();

    await userEvent.click(runUsage.getByRole("button", { name: /Claude Sonnet 4\.5/u }));
    await expect.element(runUsage.getByText("draft", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("review", { exact: true })).toBeVisible();
    await expect.element(runUsage.getByText("finalize", { exact: true })).toBeVisible();
    await userEvent.click(runUsage.getByRole("button", { name: "Exclude cache reads" }));
    await expect.element(runUsage.getByText("1.15M", { exact: true })).toBeVisible();

    const region = runUsage.element();
    expect(region.scrollWidth).toBeLessThanOrEqual(region.clientWidth + 0.5);
    const bounds = region.getBoundingClientRect();
    expect(bounds.left).toBeGreaterThanOrEqual(-0.5);
    expect(bounds.right).toBeLessThanOrEqual(window.innerWidth + 0.5);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 0.5);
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
    await expect.element(row.getByText("Awaiting approval", { exact: true })).toBeVisible();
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
