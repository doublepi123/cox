import {
  TurnItemId,
  NodeId,
  MessageId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderSessionId,
  ProviderDriverKind,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2RunStatus,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createModelCapabilities, createModelSelection } from "@t3tools/shared/model";
import {
  usageLimitBlockedRun,
  usageLimitNoticeResetAt,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import {
  deriveProviderExtensionStatuses,
  deriveReportedModelSelection,
  deriveLatestThreadRun,
  deriveProviderSubagentStatus,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  pendingProviderStartup,
  deriveThreadRuntime,
  formatModelSelectionEffort,
  formatProviderSubagentStatus,
  formatSubagentEffort,
  presentPendingBackgroundWork,
  splitPendingBackgroundWork,
  presentProviderGoal,
  formatSelectedEffort,
  presentRunStop,
  threadRuntimeHasInterruptibleRun,
} from "./threadExecution.ts";

const now = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");

const translateJapanese = (
  message: string,
  values?: Readonly<Record<string, string | number>>,
): string => {
  const translated = message === "{minutes}m {seconds}s" ? "{minutes}分{seconds}秒" : message;
  return translated.replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key] ?? `{${key}}`));
};

function run(id: string, ordinal: number, status: OrchestrationV2RunStatus) {
  return {
    id: RunId.make(id),
    threadId: v2Projection.thread.id,
    ordinal,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    modelSelection: v2Projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: status === "queued" ? null : now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

describe("thread execution presentation", () => {
  it("shows extension statuses only from the selected provider's current live session", () => {
    const instanceId = v2Projection.thread.modelSelection.instanceId;
    const providerThreadId = ProviderThreadId.make("native-status-thread");
    const sessionId = ProviderSessionId.make("native-status-session");
    const statuses = [{ key: "watch", text: "Watching" }];
    const projection = {
      thread: { ...v2Projection.thread, activeProviderThreadId: providerThreadId },
      providerThreads: [
        { id: providerThreadId, providerSessionId: sessionId, providerInstanceId: instanceId },
      ],
      providerSessions: [
        {
          id: sessionId,
          providerInstanceId: instanceId,
          status: "ready" as const,
          extensionStatuses: statuses,
        },
      ],
    };
    expect(deriveProviderExtensionStatuses(projection)).toEqual(statuses);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [
          ...projection.providerSessions,
          {
            ...projection.providerSessions[0]!,
            id: ProviderSessionId.make("unrelated"),
            extensionStatuses: [{ key: "wrong", text: "Wrong session" }],
          },
        ],
      }),
    ).toEqual(statuses);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [{ ...projection.providerSessions[0]!, status: "stopped" }],
      }),
    ).toEqual([]);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [{ ...projection.providerSessions[0]!, status: "error" }],
      }),
    ).toEqual(statuses);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [
          { ...projection.providerSessions[0]!, status: "error", extensionStatuses: [] },
        ],
      }),
    ).toEqual([]);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        providerSessions: [{ ...projection.providerSessions[0]!, extensionStatuses: undefined }],
      }),
    ).toEqual([]);
    expect(
      deriveProviderExtensionStatuses({
        ...projection,
        thread: {
          ...projection.thread,
          modelSelection: { instanceId: ProviderInstanceId.make("other"), model: "default" },
        },
      }),
    ).toEqual([]);
    expect(deriveProviderExtensionStatuses(null)).toEqual([]);
  });

  it("derives the current root failure without inheriting errors from children or previous runs", () => {
    const failed = { ...run("limited", 1, "failed"), rootNodeId: NodeId.make("root") };
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed], turnItems: [item] };
    expect(deriveThreadRuntime(projection)).toMatchObject({
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
    });
    expect(
      deriveThreadRuntime({
        ...projection,
        turnItems: [{ ...item, nodeId: NodeId.make("child") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({
        ...projection,
        runs: [{ ...failed, rootNodeId: NodeId.make("new-root") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, run("new", 2, "running")] }),
    ).toMatchObject({ status: "running", lastError: null, lastErrorClass: null });
  });

  // regression: #15029 working timers no longer reset on every background wake
  it("counts a wake run's activity from the start of the work it continues", () => {
    const workStartedAt = DateTime.makeUnsafe("2026-07-28T09:20:00.000Z");
    const wake = { ...run("wake", 2, "running"), workStartedAt };
    expect(
      deriveThreadRuntime({ ...v2Projection, runs: [run("prompt", 1, "completed"), wake] })
        ?.activityStartedAt,
    ).toBe("2026-07-28T09:20:00.000Z");
    expect(
      deriveThreadRuntime({ ...v2Projection, runs: [run("prompt", 1, "running")] })
        ?.activityStartedAt,
    ).toBe("2026-07-28T10:00:00.000Z");
  });

  it("keeps a subscription limit visible while later messages stay queued", () => {
    const failed = {
      ...run("limited", 1, "failed"),
      rootNodeId: NodeId.make("root"),
      completedAt: now,
    };
    const queued = run("queued", 2, "queued");
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed, queued], turnItems: [item] };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "failed",
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
    });
    const cancelledQueued = {
      ...run("cancelled-queued", 3, "cancelled"),
      startedAt: null,
      completedAt: now,
    };
    expect(
      usageLimitBlockedRun([failed, queued, cancelledQueued], projection.turnItems, null)?.id,
    ).toBe(failed.id);
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, queued, cancelledQueued] }),
    ).toMatchObject({ status: "failed", lastErrorClass: "usage_limit" });
    expect(
      deriveThreadRuntime({
        ...projection,
        turnItems: [{ ...item, failure: { ...item.failure, class: "provider_error" as const } }],
      }),
    ).toMatchObject({ status: "queued", lastErrorClass: null });
  });

  it("keeps live activity attached to an executing run when a newer run is queued", () => {
    const runningRun = run("run-running", 1, "running");
    const queuedRun = run("run-queued", 2, "queued");
    const projection = { ...v2Projection, runs: [queuedRun, runningRun], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(queuedRun.id);
    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: runningRun.id,
      status: "running",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "running",
      activeRunId: runningRun.id,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(true);
  });

  it("marks an open run whose provider turn already ended", () => {
    const attemptId = RunAttemptId.make("attempt-open");
    const openRun = { ...run("run-open", 1, "running"), activeAttemptId: attemptId };
    const providerTurn = (status: "running" | "failed") => ({
      id: ProviderTurnId.make("provider-turn-open"),
      providerThreadId: ProviderThreadId.make("provider-thread-open"),
      nodeId: NodeId.make("node-open"),
      runAttemptId: attemptId,
      nativeTurnRef: null,
      ordinal: 1,
      status,
      startedAt: now,
      completedAt: status === "running" ? null : now,
    });
    const projection = (status: "running" | "failed") => ({
      ...v2Projection,
      runs: [openRun],
      providerTurns: [providerTurn(status)],
      updatedAt: now,
    });

    expect(deriveThreadActivityRun(projection("running"))?.turnEnded).toBeUndefined();
    expect(deriveThreadActivityRun(projection("failed"))).toMatchObject({
      status: "running",
      turnEnded: true,
    });
  });

  // The server marks a run running before the provider opens, which can take minutes.
  it("labels an open run whose provider has not started a turn", () => {
    const attemptId = RunAttemptId.make("attempt-starting");
    const openRun = { ...run("run-starting", 1, "running"), activeAttemptId: attemptId };
    const session = {
      id: ProviderSessionId.make("session-starting"),
      driver: ProviderDriverKind.make("claudeAgent"),
      providerInstanceId: openRun.providerInstanceId,
      status: "starting" as const,
      cwd: "/repo",
      model: null,
      // The label reads only the driver.
      capabilities: {} as never,
      createdAt: now,
      updatedAt: now,
      lastError: null,
    };
    const starting = { ...v2Projection, runs: [openRun], providerSessions: [session] };

    expect(deriveThreadActivityRun(starting)?.providerStartingLabel).toBe("Starting Claude");
    expect(deriveThreadActivityRun(starting)?.providerStarting).toEqual({
      instanceId: openRun.providerInstanceId,
      driver: session.driver,
    });
    expect(
      deriveThreadActivityRun({
        ...starting,
        providerSessions: [{ ...session, startupPhase: "plugins" }],
      })?.providerStartingLabel,
    ).toBe("Loading Claude plugins");
    expect(
      deriveThreadActivityRun({
        ...starting,
        providerSessions: [{ ...session, startupPhase: "a-later-server's-phase" }],
      })?.providerStartingLabel,
    ).toBe("Starting Claude");
    // A session shared by several threads shows its phase only on the thread it names.
    const sharedPhase = (threadId: ThreadId) =>
      deriveThreadActivityRun({
        ...starting,
        providerSessions: [{ ...session, startupPhase: "mcp", startupPhaseThreadId: threadId }],
      })?.providerStartingLabel;
    expect(sharedPhase(v2Projection.thread.id)).toBe("Starting Claude MCP servers");
    expect(sharedPhase(ThreadId.make("another-thread"))).toBe("Starting Claude");
    expect(
      deriveThreadActivityRun({ ...starting, providerSessions: [] })?.providerStartingLabel,
    ).toBe("Starting");
    // Before its session exists, the run still names its provider from the instances the client knows.
    const unopened = deriveThreadActivityRun({ ...starting, providerSessions: [] }, [
      { instanceId: openRun.providerInstanceId, driver: session.driver },
    ]);
    expect(unopened?.providerStartingLabel).toBe("Starting Claude");
    expect(unopened?.providerStarting).toEqual({
      instanceId: openRun.providerInstanceId,
      driver: session.driver,
    });
    // A live session reaches its turn at once, so only a reported step shows before it.
    const live = { ...starting, providerSessions: [{ ...session, status: "ready" as const }] };
    expect(deriveThreadActivityRun(live)?.providerStartingLabel).toBeUndefined();
    expect(
      deriveThreadActivityRun({
        ...live,
        providerSessions: [{ ...session, status: "ready" as const, startupPhase: "launch" }],
      })?.providerStartingLabel,
    ).toBe("Starting Claude");
    expect(
      deriveThreadActivityRun({
        ...starting,
        providerSessions: [{ ...session, status: "stopped" as const }],
      })?.providerStartingLabel,
    ).toBe("Starting Claude");
    expect(pendingProviderStartup(live, openRun.providerInstanceId)).toBeNull();
    // Another provider's live session does not launch the one a send switches to.
    expect(pendingProviderStartup(live, ProviderInstanceId.make("other-provider"))).toEqual({
      phase: undefined,
    });
    expect(pendingProviderStartup(starting, openRun.providerInstanceId)).toEqual({
      phase: undefined,
    });
    expect(pendingProviderStartup(null, openRun.providerInstanceId)).toEqual({ phase: undefined });
    // A live session whose process is gone says so before the send reaches the server.
    expect(
      pendingProviderStartup(
        { ...live, providerSessions: [{ ...session, status: "ready", startupPhase: "launch" }] },
        openRun.providerInstanceId,
      ),
    ).toEqual({ phase: "launch" });
    // A step another thread's start reported does not hold this thread's send.
    expect(
      pendingProviderStartup(
        {
          ...live,
          providerSessions: [
            {
              ...session,
              status: "ready",
              startupPhase: "mcp",
              startupPhaseThreadId: ThreadId.make("another-thread"),
            },
          ],
        },
        openRun.providerInstanceId,
      ),
    ).toBeNull();

    const providerTurnId = ProviderTurnId.make("provider-turn-starting");
    const turnStarted = {
      ...starting,
      providerTurns: [
        {
          id: providerTurnId,
          providerThreadId: ProviderThreadId.make("provider-thread-starting"),
          nodeId: NodeId.make("node-starting"),
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal: 1,
          status: "running" as const,
          startedAt: now,
          completedAt: null,
        },
      ],
    };
    expect(deriveThreadActivityRun(turnStarted)?.providerStartingLabel).toBeUndefined();

    // A provider can still be preparing after its turn opens; its phase shows until the first output.
    const connecting = {
      ...turnStarted,
      providerSessions: [{ ...session, startupPhase: "connecting" }],
    };
    expect(deriveThreadActivityRun(connecting)?.providerStartingLabel).toBe("Connecting to Claude");
    const reasoning = {
      id: TurnItemId.make("first-output"),
      threadId: v2Projection.thread.id,
      runId: openRun.id,
      nodeId: null,
      providerThreadId: null,
      providerTurnId,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "reasoning" as const,
      status: "running" as const,
      streaming: true,
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    expect(
      deriveThreadActivityRun({ ...connecting, turnItems: [reasoning] })?.providerStartingLabel,
    ).toBeUndefined();
  });

  it("presents a held queue as the stopped run instead of queued work", () => {
    const interrupted = { ...run("run-interrupted", 1, "interrupted"), completedAt: now };
    const held = { ...run("run-held", 2, "queued"), queueHeld: true };
    const projection = { ...v2Projection, runs: [interrupted, held], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "interrupted",
      activeRunId: null,
    });

    const resumed = { ...projection, runs: [interrupted, { ...held, queueHeld: false }] };
    expect(deriveThreadRuntime(resumed)).toMatchObject({ status: "queued" });

    const onlyHeld = {
      ...projection,
      runs: [held],
      thread: { ...projection.thread, activeProviderThreadId: null },
    };
    expect(deriveLatestThreadRun(onlyHeld)).toBeNull();
    expect(deriveThreadRuntime(onlyHeld)).toBeNull();
  });

  it("does not expose a queued-only run as interruptible", () => {
    const queuedRun = run("run-queued", 1, "queued");
    const projection = { ...v2Projection, runs: [queuedRun], updatedAt: now };

    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: queuedRun.id,
      status: "queued",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "queued",
      activeRunId: null,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(false);
  });

  it("names a starting provider by its instance display name, falling back to the driver label", () => {
    const startingRun = run("run-starting", 1, "starting");
    const projection = { ...v2Projection, runs: [startingRun], updatedAt: now };
    const instanceId = startingRun.providerInstanceId;
    const driver = ProviderDriverKind.make("acpRegistry");

    expect(
      deriveThreadActivityRun(projection, [{ instanceId, driver, displayName: "OMP" }])
        ?.providerStartingLabel,
    ).toBe("Starting OMP");
    expect(
      deriveThreadActivityRun(projection, [{ instanceId, driver, displayName: undefined }])
        ?.providerStartingLabel,
    ).toBe("Starting ACP Registry");
  });
});

describe("presentPendingBackgroundWork", () => {
  it("separates work waiting only on the user from background tasks", () => {
    const presentation = splitPendingBackgroundWork([
      {
        taskId: "unlock",
        kind: "background_task",
        description: "Unlock the phone",
        needsUserAction: true,
      },
      { taskId: "build", kind: "command", description: "Build the app" },
    ]);
    expect(presentation.userAction?.title).toBe("Waiting on you · Unlock the phone");
    expect(presentation.userAction?.items.map((item) => item.taskId)).toEqual(["unlock"]);
    expect(presentation.background?.items.map((item) => item.taskId)).toEqual(["build"]);
  });

  it("names a command by its script, not the shell that wraps it", () => {
    const presentation = presentPendingBackgroundWork([
      {
        taskId: "call_1",
        kind: "command",
        description: `/bin/zsh -lc "mv a.ts b.ts\ncat > b.ts <<'EOF'\nexport {};\nEOF"`,
      },
    ]);
    expect(presentation?.items[0]?.label).toBe("mv a.ts b.ts\ncat > b.ts <<'EOF'\nexport {};\nEOF");
  });
});

describe("formatSelectedEffort", () => {
  const selection = (id: string, value: string) => ({
    instanceId: ProviderInstanceId.make("pi"),
    model: "pi-model",
    options: [{ id, value }],
  });

  it("shows the picker's label for an explicit effort and keeps unknown values", () => {
    const descriptors = [
      {
        id: "effort",
        label: "Effort",
        type: "select" as const,
        options: [{ id: "xhigh", label: "Extra High" }],
      },
    ];
    expect(formatSelectedEffort(selection("effort", "xhigh"), descriptors)).toBe("Extra High");
    expect(formatSelectedEffort(selection("effort", "legacy"), descriptors)).toBe("legacy");
    expect(formatSelectedEffort(selection("thinking", "high"))).toBe("high");
  });
});

describe("presentRunStop", () => {
  const signal = (type: "run_interrupt_request" | "run_interrupt_result", runId: RunId) => ({
    id: TurnItemId.make(`${type}:${runId}`),
    threadId: v2Projection.thread.id,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: type === "run_interrupt_result" ? ("interrupted" as const) : ("completed" as const),
    title: "Interrupt",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type,
    message: "Stopped by user",
  });
  const running = run("run-stopping", 1, "running");
  const request = signal("run_interrupt_request", running.id);

  it.each([
    { name: "no Stop", runs: [running], turnItems: [], state: null },
    {
      name: "a Stop the agent is winding down",
      runs: [running],
      turnItems: [request],
      state: "stopping",
    },
    {
      name: "a Stop the provider never confirmed",
      runs: [running],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
    {
      name: "a Stop that ended the run",
      runs: [running],
      turnItems: [request, signal("run_interrupt_result", running.id)],
      state: null,
    },
    {
      name: "a settled run's background work still stopping",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [request],
      state: null,
    },
    {
      name: "a settled run whose background work ignored Stop",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
    {
      name: "a settled run whose background work ignored Stop, with a queued follow-up",
      runs: [
        { ...running, status: "completed" as const, completedAt: now },
        run("run-queued", 2, "queued"),
      ],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
  ])("presents $name", ({ runs, turnItems, state }) => {
    expect(presentRunStop({ runs, turnItems })?.state ?? null).toBe(state);
  });
});

describe("deriveRunlessWorkStartedAt", () => {
  const later = DateTime.makeUnsafe("2026-07-28T10:05:00.000Z");
  const rootTurn = (
    status: OrchestrationV2ExecutionNode["status"],
    startedAt = now,
  ): OrchestrationV2ExecutionNode => ({
    id: NodeId.make("child-root"),
    threadId: v2Projection.thread.id,
    runId: null,
    parentNodeId: null,
    rootNodeId: NodeId.make("child-root"),
    kind: "root_turn",
    status,
    countsForRun: false,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt,
    completedAt: null,
  });

  const nativeChild = {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      creationSource: "provider" as const,
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent" as const,
        rootThreadId: ThreadId.make("parent"),
      },
    },
  };

  it("times a provider-native subagent from its runless root turn while it works", () => {
    const projection = { ...nativeChild, nodes: [rootTurn("running", later)] };
    expect(deriveRunlessWorkStartedAt(projection)).toBe("2026-07-28T10:05:00.000Z");
    expect(deriveThreadRuntime(projection)).toBeNull();
  });

  it("ignores root turns that belong to a run, and threads the provider does not run", () => {
    const owned = { ...rootTurn("running"), runId: RunId.make("run-1") };
    expect(deriveRunlessWorkStartedAt({ ...nativeChild, nodes: [owned] })).toBeNull();
    expect(
      deriveRunlessWorkStartedAt({ ...v2Projection, nodes: [rootTurn("running")] }),
    ).toBeNull();
  });
});

describe("deriveProviderSubagentStatus", () => {
  const root = {
    id: NodeId.make("child-root"),
    threadId: v2Projection.thread.id,
    runId: null,
    parentNodeId: null,
    rootNodeId: NodeId.make("child-root"),
    kind: "root_turn" as const,
    status: "completed" as const,
    countsForRun: false,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt: now,
    completedAt: now,
  };
  const child = (creationSource: "provider" | "mcp") => ({
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      creationSource,
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        relationshipToParent: "subagent" as const,
        rootThreadId: ThreadId.make("parent"),
      },
    },
    nodes: [root],
  });

  it("leaves T3 delegated tasks and ordinary threads alone", () => {
    expect(deriveProviderSubagentStatus(child("mcp"))).toBeNull();
    expect(deriveProviderSubagentStatus({ ...v2Projection, nodes: [root] })).toBeNull();
  });
});

describe("provider-reported model selection", () => {
  const selected = v2Projection.thread.modelSelection;
  const reported = { ...selected, options: [{ id: "reasoningEffort", value: "default" }] };
  const providerThread = {
    id: ProviderThreadId.make("active"),
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: selected.instanceId,
    providerSessionId: ProviderSessionId.make("session"),
    appThreadId: v2Projection.thread.id,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle" as const,
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    nativeMetadata: { modelSelection: reported },
  };
  const projection = {
    ...v2Projection,
    thread: { ...v2Projection.thread, activeProviderThreadId: providerThread.id },
    providerThreads: [providerThread],
  };

  it("reads only the active provider thread's reported selection", () => {
    expect(deriveReportedModelSelection(projection)).toBe(reported);
    expect(
      deriveReportedModelSelection({
        ...projection,
        thread: { ...projection.thread, activeProviderThreadId: null },
      }),
    ).toBeNull();
    expect(
      deriveReportedModelSelection({
        ...projection,
        providerThreads: [
          { ...providerThread, providerInstanceId: ProviderInstanceId.make("other") },
        ],
      }),
    ).toBeNull();
  });
});

describe("formatModelSelectionEffort", () => {
  it("reads ACP thought_level and role: reasoning controls for cataloged and uncataloged models", () => {
    const models = [
      {
        slug: "gemini-4-neon",
        name: "Gemini 4 Neon",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: "thought_level",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        }),
      },
      {
        slug: "acp-custom-agent",
        name: "ACP Custom Agent",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: "custom_thinking_mode",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [{ id: "deep", label: "Deep" }],
            },
          ],
        }),
      },
    ];
    const antigravitySelection = createModelSelection(
      ProviderInstanceId.make("antigravity"),
      "gemini-4-neon",
      [{ id: "thought_level", value: "high" }],
    );
    const customSelection = createModelSelection(
      ProviderInstanceId.make("acpRegistry"),
      "acp-custom-agent",
      [{ id: "custom_thinking_mode", value: "deep" }],
    );
    const uncatalogedSelection = createModelSelection(
      ProviderInstanceId.make("antigravity"),
      "gemini-4-neon-preview",
      [{ id: "thought_level", value: "high" }],
    );

    expect(formatModelSelectionEffort(antigravitySelection, models)).toBe("High");
    expect(formatModelSelectionEffort(customSelection, models)).toBe("Deep");
    expect(
      formatSubagentEffort({
        modelSlug: "gemini-4-neon-preview",
        modelSelection: uncatalogedSelection,
        provider: { driver: ProviderDriverKind.make("antigravity"), models },
      }),
    ).toBe("high");
    expect(formatSelectedEffort(customSelection, models[1]?.capabilities?.optionDescriptors)).toBe(
      "Deep",
    );
  });
});

describe("presentProviderGoal", () => {
  it("localizes goal and subagent durations", () => {
    expect(
      presentProviderGoal(
        { objective: "Ship the feature", status: "paused", timeUsedSeconds: 125 },
        false,
        translateJapanese,
      ).usage,
    ).toBe("2分5秒");
    expect(
      formatProviderSubagentStatus(
        {
          status: "completed",
          startedAt: "2026-07-28T10:00:00.000Z",
          completedAt: "2026-07-28T10:02:05.000Z",
        },
        0,
        translateJapanese,
      ),
    ).toBe("Completed in 2分5秒");
  });

  it("formats million-token goals with the app's decimal separator", () => {
    expect(
      presentProviderGoal(
        {
          objective: "Ship the feature",
          status: "active",
          tokensUsed: 1_500_000,
          tokenBudget: 2_000_000,
        },
        true,
        translateJapanese,
        "de-DE",
      ).usage,
    ).toBe("1,5m / 2m tokens");
  });

  it("rolls token counts that round to 1000k over to 1m", () => {
    const usage = (tokensUsed: number) =>
      presentProviderGoal(
        { objective: "Ship the feature", status: "active", tokensUsed, tokenBudget: 2_000_000 },
        true,
        translateJapanese,
      ).usage;
    expect(usage(999_499)).toBe("999k / 2m tokens");
    expect(usage(999_500)).toBe("1m / 2m tokens");
    expect(usage(999_999)).toBe("1m / 2m tokens");
    expect(usage(1_000_000)).toBe("1m / 2m tokens");
    expect(
      presentProviderGoal(
        {
          objective: "Ship the feature",
          status: "paused",
          tokensUsed: 999_500,
          tokenBudget: 999_500,
        },
        false,
        translateJapanese,
      ).usage,
    ).toBe("1m / 1m tokens");
  });
});

describe("usageLimitNoticeResetAt", () => {
  const runId = RunId.make("limited-run");
  const stoppedAt = "2026-07-28T10:00:00.000Z";
  const retryAt = "2026-07-28T10:02:00.000Z";
  const expired = "2026-07-28T09:00:00.000Z";
  const later = "2026-07-28T11:00:00.000Z";
  const recovery = { runId, resetAt: retryAt, autoResume: true, snooze: false };
  const cancelled = { ...recovery, autoResume: false };
  const snoozed = { ...cancelled, snooze: true };
  const otherRun = { ...recovery, runId: RunId.make("earlier-run") };
  it.each([
    ["the provider's later reset", later, recovery, null, stoppedAt, later],
    [
      "a retry armed for the run when the provider gave no reset",
      null,
      recovery,
      null,
      stoppedAt,
      retryAt,
    ],
    [
      "a retry armed for the run over an expired reset",
      expired,
      recovery,
      null,
      stoppedAt,
      retryAt,
    ],
    ["a retry the recovery's pending snooze holds", null, snoozed, retryAt, stoppedAt, retryAt],
    [
      "the expired reset when the recovery is for another run",
      expired,
      otherRun,
      null,
      stoppedAt,
      expired,
    ],
    [
      "nothing when the recovery's own reset has expired",
      null,
      { ...recovery, resetAt: expired },
      null,
      stoppedAt,
      null,
    ],
    [
      "the expired reset after auto-resume is cancelled",
      expired,
      cancelled,
      null,
      stoppedAt,
      expired,
    ],
    [
      "nothing after Stop holds the retry without auto-resume",
      null,
      cancelled,
      null,
      stoppedAt,
      null,
    ],
    ["nothing once the recovery's snooze has passed", null, snoozed, retryAt, retryAt, null],
  ] as const)("offers %s", (_label, resetAt, limitRecovery, snoozedUntil, now, expected) => {
    expect(
      usageLimitNoticeResetAt({
        runId,
        resetAt,
        stoppedAtMs: Date.parse(stoppedAt),
        recovery: limitRecovery,
        snoozedUntilMs: snoozedUntil === null ? null : Date.parse(snoozedUntil),
        nowMs: Date.parse(now),
      }),
    ).toBe(expected);
  });
});
