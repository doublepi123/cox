import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderRef,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveOmoDagRuns,
  omoDagCounts,
  omoDagNodeCategory,
  type OmoDagGraph,
  type OmoDagProjectionSubagent,
} from "./omoDag.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import { mergeOlderSubagentsIntoProjection } from "./threadHistoryMerge.ts";

const parentThreadId = ThreadId.make("parent");
const providerInstanceId = ProviderInstanceId.make("omo-main");
const ompProviderInstanceId = ProviderInstanceId.make("omp-main");
const ompDriver = ProviderDriverKind.make("omp");

function graph(overrides: Partial<OmoDagGraph> = {}): OmoDagGraph {
  return {
    schemaVersion: 1,
    runId: "run-1",
    parentSessionId: "native-parent",
    generation: 1,
    lastSeq: 4,
    name: "Mass ULW",
    status: "running",
    createdAt: 100,
    updatedAt: 200,
    nodes: [
      { id: "plan", label: "Plan", prompt: "Plan the work", state: "completed", attempt: 1 },
      {
        id: "build",
        label: "Build",
        prompt: "Build the feature",
        state: "running",
        attempt: 2,
        taskId: "task-build",
      },
    ],
    edges: [{ from: "plan", to: "build" }],
    waves: [
      { index: 0, nodeIds: ["plan"] },
      { index: 1, nodeIds: ["build"] },
    ],
    ...overrides,
  };
}

function nativeRef(
  nativeId: string,
  driver = ProviderDriverKind.make("omo"),
): OrchestrationV2ProviderRef {
  return { driver, nativeId, strength: "strong" };
}

function subagent(overrides: Partial<OmoDagProjectionSubagent> = {}): OrchestrationV2Subagent {
  return {
    id: NodeId.make("coordinator"),
    threadId: parentThreadId,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("omo"),
    providerInstanceId,
    providerThreadId: ProviderThreadId.make("provider-thread"),
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "",
    title: null,
    model: null,
    result: null,
    status: "running",
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-12-23T00:00:00.000Z"),
    ...overrides,
  };
}

describe("OMO dependency graph projection", () => {
  it("shows the matching native task error when the upstream graph omits the node error", () => {
    const failed = graph({
      status: "failed",
      nodes: [
        {
          id: "failed",
          label: "Failed",
          prompt: "Work",
          state: "failed",
          attempt: 1,
          taskId: "task-failed",
        },
      ],
      edges: [],
      waves: [],
    });
    const [run] = deriveOmoDagRuns([
      subagent({ workflow: { phases: [], agents: [], graph: failed } }),
      subagent({
        id: NodeId.make("failed-task"),
        nativeTaskRef: nativeRef("task-failed"),
        status: "failed",
        result: "Original native fixture failure",
      }),
    ]);
    expect(run?.nodes[0]?.lastError).toEqual({
      code: "native_task_failed",
      message: "Original native fixture failure",
    });
    expect(failed.nodes[0]?.lastError).toBeUndefined();
  });
  it("resolves missing node metadata only from the matching native OMO task", () => {
    const matching = subagent({
      id: NodeId.make("worker"),
      nativeTaskRef: nativeRef("task-build"),
      model: "service/actual-model",
      progress: "Editing the graph",
      childThreadId: ThreadId.make("child-build"),
    });
    const runs = deriveOmoDagRuns([
      subagent({ workflow: { phases: [], agents: [], graph: graph() } }),
      subagent({
        id: NodeId.make("wrong-session"),
        providerThreadId: ProviderThreadId.make("old-provider-thread"),
        nativeTaskRef: nativeRef("task-build"),
        model: "wrong-session-model",
      }),
      matching,
      subagent({
        id: NodeId.make("wrong-instance"),
        providerInstanceId: ProviderInstanceId.make("omo-other"),
        nativeTaskRef: nativeRef("task-build"),
        model: "wrong-instance-model",
        childThreadId: ThreadId.make("wrong-instance-child"),
      }),
      subagent({
        id: NodeId.make("wrong-parent"),
        threadId: ThreadId.make("other-parent"),
        nativeTaskRef: nativeRef("task-build"),
        model: "wrong-parent-model",
      }),
      subagent({
        id: NodeId.make("wrong-origin"),
        origin: "app_owned",
        nativeTaskRef: nativeRef("task-build"),
        model: "wrong-origin-model",
      }),
      subagent({
        id: NodeId.make("wrong-driver"),
        driver: ProviderDriverKind.make("codex"),
        nativeTaskRef: nativeRef("task-build"),
        model: "wrong-driver-model",
      }),
      subagent({
        id: NodeId.make("wrong-native-driver"),
        nativeTaskRef: nativeRef("task-build", ProviderDriverKind.make("codex")),
        model: "wrong-native-driver-model",
      }),
    ]);

    expect(runs).toHaveLength(1);
    expect(runs[0]?.nodes[1]).toMatchObject({
      id: "build",
      model: "service/actual-model",
      progress: "Editing the graph",
      childThreadId: "child-build",
      subagentId: "worker",
      state: "running",
      attempt: 2,
    });
  });

  it("uses only actual projected child links and never links pending nodes without a child", () => {
    const pendingGraph = graph({
      nodes: [
        {
          id: "explicit",
          label: "Explicit",
          prompt: "Keep graph values",
          state: "paused",
          attempt: 3,
          taskId: "task-build",
          model: "graph/model",
          progress: "Graph progress",
          childThreadId: ThreadId.make("graph-child"),
        },
        {
          id: "pending",
          label: "Pending",
          prompt: "Wait",
          state: "pending",
          attempt: 0,
        },
      ],
    });
    const [run] = deriveOmoDagRuns([
      subagent({ workflow: { phases: [], agents: [], graph: pendingGraph } }),
      subagent({
        id: NodeId.make("worker"),
        nativeTaskRef: nativeRef("task-build"),
        model: "projection/model",
        progress: "Projection progress",
        childThreadId: ThreadId.make("projection-child"),
      }),
    ]);

    expect(run?.nodes[0]).toMatchObject({
      model: "projection/model",
      progress: "Graph progress",
      childThreadId: "projection-child",
    });
    expect(run?.nodes[1]?.childThreadId).toBeUndefined();
    expect(run?.nodes[1]?.subagentId).toBeUndefined();
    expect(run?.nodes[1]?.model).toBeUndefined();
  });

  it("keeps multiple runs stable, ordered and free of coordinator pseudo-nodes", () => {
    const older = graph({
      runId: "older",
      name: "Older run",
      updatedAt: 100,
      nodes: [{ id: "only", label: "Only node", prompt: "Work", state: "completed", attempt: 1 }],
      edges: [],
      waves: [{ index: 0, nodeIds: ["only"] }],
    });
    const newer = graph({ runId: "newer", name: "Newer run", updatedAt: 300 });
    const sources = [
      subagent({ id: NodeId.make("first"), workflow: { phases: [], agents: [], graph: older } }),
      subagent({ id: NodeId.make("second"), workflow: { phases: [], agents: [], graph: newer } }),
    ];

    const first = deriveOmoDagRuns(sources);
    const second = deriveOmoDagRuns(sources);
    expect(first.map((run) => run.id)).toEqual(["second:newer", "first:older"]);
    expect(second.map((run) => run.id)).toEqual(first.map((run) => run.id));
    expect(first.flatMap((run) => run.nodes).map((node) => node.id)).toEqual([
      "plan",
      "build",
      "only",
    ]);
    expect(first.flatMap((run) => run.nodes)).not.toContainEqual(
      expect.objectContaining({ id: "coordinator" }),
    );
  });

  it("derives OMP graphs and links nodes to the current agent task scoped by provider and session", () => {
    const ompGraph = graph({
      runId: "batch-2",
      name: "OmpNativeDelivery batch 2",
      nodes: [
        {
          id: "inspect",
          label: "Inspect OMP graph",
          prompt: "Inspect native batch",
          state: "running",
          attempt: 2,
          taskId: "Anna",
        },
        {
          id: "verify",
          label: "Verify OMP projection",
          prompt: "Verify native batch",
          state: "failed",
          attempt: 3,
          taskId: "Bob",
        },
      ],
      edges: [{ from: "inspect", to: "verify" }],
      waves: [
        { index: 0, nodeIds: ["inspect"] },
        { index: 1, nodeIds: ["verify"] },
      ],
    });
    const failedHistoricalAnna = subagent({
      id: NodeId.make("omp-anna-old"),
      driver: ompDriver,
      providerInstanceId: ompProviderInstanceId,
      nativeTaskRef: nativeRef("Anna", ompDriver),
      status: "failed",
      result: "Earlier historical failure",
      model: "omp/stale-model",
      progress: "Stale progress",
    });
    const matchingAnna = subagent({
      id: NodeId.make("omp-anna"),
      driver: ompDriver,
      providerInstanceId: ompProviderInstanceId,
      nativeTaskRef: nativeRef("Anna", ompDriver),
      status: "running",
      model: "omp/current-model",
      progress: "Updating OMP graph",
    });
    const matchingBob = subagent({
      id: NodeId.make("omp-bob"),
      driver: ompDriver,
      providerInstanceId: ompProviderInstanceId,
      nativeTaskRef: nativeRef("Bob", ompDriver),
      status: "failed",
      result: "Bob native failure",
    });
    const [run] = deriveOmoDagRuns([
      subagent({
        id: NodeId.make("omp-coordinator"),
        driver: ompDriver,
        providerInstanceId: ompProviderInstanceId,
        workflow: { phases: [], agents: [], graph: ompGraph },
      }),
      failedHistoricalAnna,
      matchingAnna,
      matchingBob,
      subagent({
        id: NodeId.make("omp-wrong-instance"),
        driver: ompDriver,
        providerInstanceId: ProviderInstanceId.make("omp-other"),
        nativeTaskRef: nativeRef("Anna", ompDriver),
        status: "running",
        model: "omp/wrong-instance",
      }),
      subagent({
        id: NodeId.make("omp-wrong-parent"),
        threadId: ThreadId.make("other-parent"),
        driver: ompDriver,
        providerInstanceId: ompProviderInstanceId,
        nativeTaskRef: nativeRef("Anna", ompDriver),
        status: "running",
        model: "omp/wrong-parent",
      }),
      subagent({
        id: NodeId.make("omp-wrong-session"),
        driver: ompDriver,
        providerInstanceId: ompProviderInstanceId,
        providerThreadId: ProviderThreadId.make("old-provider-thread"),
        nativeTaskRef: nativeRef("Anna", ompDriver),
        status: "running",
        model: "omp/wrong-session",
      }),
      subagent({
        id: NodeId.make("omo-wrong-driver"),
        driver: ProviderDriverKind.make("omo"),
        providerInstanceId: ompProviderInstanceId,
        nativeTaskRef: nativeRef("Anna"),
        status: "running",
        model: "omo/wrong-driver",
      }),
      subagent({
        id: NodeId.make("omp-wrong-ref-driver"),
        driver: ompDriver,
        providerInstanceId: ompProviderInstanceId,
        nativeTaskRef: nativeRef("Anna"),
        status: "running",
        model: "omp/wrong-ref-driver",
      }),
    ]);

    expect(run).toMatchObject({
      id: "omp-coordinator:batch-2",
      name: "OmpNativeDelivery batch 2",
      driver: "omp",
    });
    expect(run?.nodes[0]).toMatchObject({
      id: "inspect",
      model: "omp/current-model",
      progress: "Updating OMP graph",
      subagentId: "omp-anna",
      subagentStatus: "running",
    });
    expect(run?.nodes[1]).toMatchObject({
      id: "verify",
      subagentId: "omp-bob",
      subagentStatus: "failed",
      lastError: { code: "native_task_failed", message: "Bob native failure" },
    });
  });

  it("does not link an unmatched or historical terminal worker as live", () => {
    const ompGraph = graph({
      runId: "retry-batch",
      nodes: [
        {
          id: "retry",
          label: "Retry OMP task",
          prompt: "Retry work",
          state: "running",
          attempt: 2,
          taskId: "Anna",
        },
        {
          id: "missing",
          label: "Unmatched OMP task",
          prompt: "Missing work",
          state: "running",
          attempt: 1,
          taskId: "Carol",
        },
      ],
      edges: [{ from: "retry", to: "missing" }],
      waves: [
        { index: 0, nodeIds: ["retry"] },
        { index: 1, nodeIds: ["missing"] },
      ],
    });
    const coordinator = subagent({
      id: NodeId.make("omp-coordinator"),
      driver: ompDriver,
      providerInstanceId: ompProviderInstanceId,
      workflow: { phases: [], agents: [], graph: ompGraph },
    });
    const failedAnna = subagent({
      id: NodeId.make("omp-anna-old"),
      driver: ompDriver,
      providerInstanceId: ompProviderInstanceId,
      nativeTaskRef: nativeRef("Anna", ompDriver),
      status: "failed",
      result: "Old attempt failed",
      model: "omp/stale-model",
      progress: "Old attempt progress",
    });
    const [historical] = deriveOmoDagRuns([
      coordinator,
      failedAnna,
      subagent({
        id: NodeId.make("omp-carol-old"),
        driver: ompDriver,
        providerInstanceId: ompProviderInstanceId,
        nativeTaskRef: nativeRef("Carol", ompDriver),
        status: "completed",
        model: "omp/completed-model",
      }),
    ]);
    expect(historical?.nodes[0]).toMatchObject({
      id: "retry",
      state: "running",
      attempt: 2,
    });
    expect(historical?.nodes[0]?.subagentId).toBeUndefined();
    expect(historical?.nodes[0]?.subagentStatus).toBeUndefined();
    expect(historical?.nodes[0]?.model).toBeUndefined();
    expect(historical?.nodes[0]?.progress).toBeUndefined();
    expect(historical?.nodes[1]?.subagentId).toBeUndefined();

    const liveAnna = subagent({
      id: NodeId.make("omp-anna-current"),
      driver: ompDriver,
      providerInstanceId: ompProviderInstanceId,
      nativeTaskRef: nativeRef("Anna", ompDriver),
      status: "running",
      model: "omp/live-model",
      progress: "Current attempt progress",
    });
    const [live] = deriveOmoDagRuns([coordinator, failedAnna, liveAnna]);
    expect(live?.nodes[0]).toMatchObject({
      subagentId: "omp-anna-current",
      subagentStatus: "running",
      model: "omp/live-model",
      progress: "Current attempt progress",
    });
    expect(live?.nodes[1]?.subagentId).toBeUndefined();
  });

  it("keeps OMO and OMP native task links isolated by driver in the same session", () => {
    const sharedGraph = graph({
      nodes: [
        {
          id: "shared",
          label: "Shared task id",
          prompt: "Work",
          state: "completed",
          attempt: 1,
          taskId: "shared-task",
        },
      ],
      edges: [],
      waves: [{ index: 0, nodeIds: ["shared"] }],
    });
    const runs = deriveOmoDagRuns([
      subagent({
        id: NodeId.make("omo-coordinator"),
        providerInstanceId: ProviderInstanceId.make("shared-instance"),
        workflow: { phases: [], agents: [], graph: { ...sharedGraph, runId: "omo-run" } },
      }),
      subagent({
        id: NodeId.make("omo-worker"),
        providerInstanceId: ProviderInstanceId.make("shared-instance"),
        nativeTaskRef: nativeRef("shared-task"),
        status: "completed",
        model: "omo/model",
      }),
      subagent({
        id: NodeId.make("omp-coordinator"),
        driver: ompDriver,
        providerInstanceId: ProviderInstanceId.make("shared-instance"),
        workflow: { phases: [], agents: [], graph: { ...sharedGraph, runId: "omp-run" } },
      }),
      subagent({
        id: NodeId.make("omp-worker"),
        driver: ompDriver,
        providerInstanceId: ProviderInstanceId.make("shared-instance"),
        nativeTaskRef: nativeRef("shared-task", ompDriver),
        status: "completed",
        model: "omp/model",
      }),
    ]);
    expect(runs.map((run) => [run.id, run.nodes[0]?.subagentId, run.nodes[0]?.model])).toEqual([
      ["omo-coordinator:omo-run", "omo-worker", "omo/model"],
      ["omp-coordinator:omp-run", "omp-worker", "omp/model"],
    ]);
  });

  it("ignores non-OMO and graph-less subagents without changing snapshot state", () => {
    const snapshot = graph({
      generation: 7,
      lastSeq: 11,
      status: "failed",
      nodes: [
        {
          id: "failed",
          label: "Failed node",
          prompt: "Raw prompt",
          state: "failed",
          attempt: 4,
          lastError: { code: "native_failed", message: "Raw error" },
        },
      ],
    });
    const runs = deriveOmoDagRuns([
      subagent({ workflow: { phases: [], agents: [], graph: snapshot } }),
      subagent({ id: NodeId.make("no-graph") }),
      subagent({
        id: NodeId.make("app"),
        origin: "app_owned",
        workflow: { phases: [], agents: [], graph: graph() },
      }),
      subagent({
        id: NodeId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        workflow: { phases: [], agents: [], graph: graph() },
      }),
    ]);

    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ generation: 7, lastSeq: 11, status: "failed" });
    expect(runs[0]?.nodes[0]).toMatchObject({
      state: "failed",
      prompt: "Raw prompt",
      lastError: { code: "native_failed", message: "Raw error" },
    });
    expect(snapshot.lastSeq).toBe(11);
  });

  it("deduplicates repeated snapshots and retries of the same native graph in any order", () => {
    const older = subagent({
      id: NodeId.make("old-coordinator"),
      runId: RunId.make("turn-old"),
      status: "failed",
      updatedAt: DateTime.makeUnsafe("2026-12-23T00:00:01.000Z"),
      workflow: {
        phases: [],
        agents: [],
        graph: graph({
          runId: "shared-run",
          generation: 1,
          lastSeq: 4,
          status: "failed",
          nodes: [
            { id: "plan", label: "Plan", prompt: "Plan", state: "completed", attempt: 1 },
            {
              id: "build",
              label: "Build",
              prompt: "Build",
              state: "failed",
              attempt: 1,
              taskId: "task-build",
            },
          ],
        }),
      },
    });
    const newer = subagent({
      id: NodeId.make("new-coordinator"),
      runId: RunId.make("turn-new"),
      status: "running",
      updatedAt: DateTime.makeUnsafe("2026-12-23T00:00:02.000Z"),
      workflow: {
        name: "Mass ULW",
        phases: [],
        agents: [],
        graph: graph({
          runId: "shared-run",
          generation: 2,
          lastSeq: 9,
          name: "Mass ULW",
          status: "running",
          updatedAt: 500,
          nodes: [
            { id: "plan", label: "Plan", prompt: "Plan", state: "completed", attempt: 1 },
            {
              id: "build",
              label: "Build",
              prompt: "Build",
              state: "running",
              attempt: 2,
              taskId: "task-build",
            },
          ],
        }),
      },
    });
    const worker = subagent({
      id: NodeId.make("worker"),
      nativeTaskRef: nativeRef("task-build"),
      status: "running",
      model: "omo/current-model",
      progress: "Retrying the build",
      childThreadId: ThreadId.make("child-build"),
    });

    for (const ordered of [
      [older, newer],
      [newer, older],
      [newer, older, newer],
    ]) {
      const runs = deriveOmoDagRuns([...ordered, worker]);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        id: "new-coordinator:shared-run",
        generation: 2,
        lastSeq: 9,
        status: "running",
        updatedAt: 500,
        name: "Mass ULW",
        turnId: "turn-new",
        displayTitle: "Mass ULW",
      });
      expect(runs[0]?.edges).toEqual([{ from: "plan", to: "build" }]);
      expect(runs[0]?.nodes[1]).toMatchObject({
        id: "build",
        state: "running",
        attempt: 2,
        model: "omo/current-model",
        progress: "Retrying the build",
        childThreadId: "child-build",
        subagentId: "worker",
        subagentStatus: "running",
      });
    }
  });

  it("breaks identical snapshot ties deterministically by coordinator id", () => {
    const tiedGraph = () =>
      graph({ runId: "tie-run", generation: 2, lastSeq: 7, createdAt: 100, updatedAt: 300 });
    const first = subagent({
      id: NodeId.make("dup-z"),
      workflow: { phases: [], agents: [], graph: tiedGraph() },
    });
    const second = subagent({
      id: NodeId.make("dup-a"),
      workflow: { phases: [], agents: [], graph: tiedGraph() },
    });
    for (const ordered of [
      [first, second],
      [second, first],
    ]) {
      const runs = deriveOmoDagRuns(ordered);
      expect(runs.map((run) => run.id)).toEqual(["dup-a:tie-run"]);
    }
  });

  it.each(["omo", "omp"] as const)(
    "keeps distinct %s pools with identical node IDs and their own edges",
    (driver) => {
      const driverKind = ProviderDriverKind.make(driver);
      const instance = driver === "omo" ? providerInstanceId : ompProviderInstanceId;
      const sharedNodes = [
        { id: "shared-a", label: "Shared A", prompt: "A", state: "completed" as const, attempt: 1 },
        { id: "shared-b", label: "Shared B", prompt: "B", state: "running" as const, attempt: 1 },
      ];
      const firstGraph = graph({
        runId: "pool-alpha",
        name: "review",
        updatedAt: 200,
        nodes: sharedNodes,
        edges: [{ from: "shared-a", to: "shared-b" }],
        waves: [
          { index: 0, nodeIds: ["shared-a"] },
          { index: 1, nodeIds: ["shared-b"] },
        ],
      });
      const secondGraph = graph({
        runId: "pool-beta",
        name: "review",
        updatedAt: 300,
        nodes: sharedNodes,
        edges: [],
        waves: [{ index: 0, nodeIds: ["shared-a", "shared-b"] }],
      });
      const runs = deriveOmoDagRuns([
        subagent({
          id: NodeId.make("alpha-coordinator"),
          driver: driverKind,
          providerInstanceId: instance,
          workflow: { phases: [], agents: [], graph: firstGraph },
        }),
        subagent({
          id: NodeId.make("beta-coordinator"),
          driver: driverKind,
          providerInstanceId: instance,
          workflow: { phases: [], agents: [], graph: secondGraph },
        }),
      ]);

      expect(runs.map((run) => run.id)).toEqual([
        "beta-coordinator:pool-beta",
        "alpha-coordinator:pool-alpha",
      ]);
      const alpha = runs.find((run) => run.id === "alpha-coordinator:pool-alpha");
      const beta = runs.find((run) => run.id === "beta-coordinator:pool-beta");
      expect(alpha?.nodes.map((node) => node.id)).toEqual(["shared-a", "shared-b"]);
      expect(beta?.nodes.map((node) => node.id)).toEqual(["shared-a", "shared-b"]);
      expect(alpha?.edges).toEqual([{ from: "shared-a", to: "shared-b" }]);
      expect(beta?.edges).toEqual([]);
    },
  );

  it("ignores coordinator and repeated native records without losing or inventing node links", () => {
    const coordinatorGraph = graph({
      runId: "coordinator-run",
      nodes: [
        {
          id: "collision",
          label: "Coordinator collision",
          prompt: "Should never link to a coordinator",
          state: "failed",
          attempt: 1,
          taskId: "coordinator-run",
        },
        {
          id: "build",
          label: "Build",
          prompt: "Build the feature",
          state: "running",
          attempt: 2,
          taskId: "task-build",
        },
      ],
      edges: [{ from: "collision", to: "build" }],
    });
    const olderCoordinator = subagent({
      id: NodeId.make("old-coordinator"),
      nativeTaskRef: nativeRef("coordinator-run"),
      workflow: {
        phases: [],
        agents: [],
        graph: graph({ ...coordinatorGraph, generation: 1, lastSeq: 2, updatedAt: 150 }),
      },
    });
    const currentCoordinator = subagent({
      id: NodeId.make("coordinator"),
      nativeTaskRef: nativeRef("coordinator-run"),
      workflow: {
        phases: [],
        agents: [],
        graph: graph({ ...coordinatorGraph, generation: 2, lastSeq: 5, updatedAt: 300 }),
      },
    });
    const repeatedOld = subagent({
      id: NodeId.make("build-old"),
      nativeTaskRef: nativeRef("task-build"),
      status: "failed",
      result: "Old attempt failed",
      model: "omo/stale-model",
      updatedAt: DateTime.makeUnsafe("2026-12-23T00:00:01.000Z"),
    });
    const current = subagent({
      id: NodeId.make("build-current"),
      nativeTaskRef: nativeRef("task-build"),
      status: "running",
      model: "omo/live-model",
      progress: "Building now",
      updatedAt: DateTime.makeUnsafe("2026-12-23T00:00:02.000Z"),
    });
    const olderRepeatedRecord = subagent({
      id: NodeId.make("build-repeat"),
      nativeTaskRef: nativeRef("task-build"),
      status: "running",
      model: "omo/repeated-model",
      progress: "Repeated old record",
      updatedAt: DateTime.makeUnsafe("2026-12-23T00:00:01.500Z"),
    });

    const runs = deriveOmoDagRuns([
      currentCoordinator,
      current,
      olderRepeatedRecord,
      repeatedOld,
      olderCoordinator,
    ]);

    expect(runs).toHaveLength(1);
    expect(runs[0]?.id).toBe("coordinator:coordinator-run");
    expect(runs[0]?.nodes[0]?.subagentId).toBeUndefined();
    expect(runs[0]?.nodes[0]?.model).toBeUndefined();
    expect(runs[0]?.nodes[1]).toMatchObject({
      id: "build",
      subagentId: "build-current",
      subagentStatus: "running",
      model: "omo/live-model",
      progress: "Building now",
    });
    expect(runs[0]?.edges).toEqual([{ from: "collision", to: "build" }]);
  });

  it("preserves partial failures and waiting states without changing node details", () => {
    const input = graph({
      runId: "partial-run",
      status: "running",
      nodes: [
        { id: "done", label: "Done", prompt: "", state: "completed", attempt: 1 },
        {
          id: "failed",
          label: "Failed",
          prompt: "",
          state: "failed",
          attempt: 2,
          lastError: { code: "node_failed", message: "Node failed" },
        },
        { id: "active", label: "Active", prompt: "", state: "running", attempt: 1 },
        { id: "pending", label: "Pending", prompt: "", state: "pending", attempt: 0 },
        { id: "blocked", label: "Blocked", prompt: "", state: "blocked", attempt: 0 },
        { id: "scheduled", label: "Scheduled", prompt: "", state: "scheduled", attempt: 0 },
        { id: "paused", label: "Paused", prompt: "", state: "paused", attempt: 1 },
        { id: "cancelled", label: "Cancelled", prompt: "", state: "cancelled", attempt: 1 },
        { id: "skipped", label: "Skipped", prompt: "", state: "skipped", attempt: 0 },
      ],
      edges: [
        { from: "done", to: "active" },
        { from: "active", to: "pending" },
      ],
      waves: [
        { index: 0, nodeIds: ["done"] },
        { index: 1, nodeIds: ["failed", "active"] },
        {
          index: 2,
          nodeIds: ["pending", "blocked", "scheduled", "paused", "cancelled", "skipped"],
        },
      ],
    });
    const [run] = deriveOmoDagRuns([
      subagent({ workflow: { phases: [], agents: [], graph: input } }),
    ]);

    expect(run).toMatchObject({ id: "coordinator:partial-run", status: "running" });
    expect(run?.nodes.map((node) => node.state)).toEqual([
      "completed",
      "failed",
      "running",
      "pending",
      "blocked",
      "scheduled",
      "paused",
      "cancelled",
      "skipped",
    ]);
    expect(run?.nodes[1]?.lastError).toEqual({ code: "node_failed", message: "Node failed" });
    expect(run?.edges).toEqual([
      { from: "done", to: "active" },
      { from: "active", to: "pending" },
    ]);
    expect(omoDagCounts(run === undefined ? [] : [run])).toEqual({
      total: 9,
      running: 1,
      waiting: 4,
      completed: 1,
      failed: 1,
      cancelled: 1,
      skipped: 1,
    });
  });

  it("derives display titles from workflow, phase, coordinator and safe short descriptions", () => {
    const baseGraph = graph({ runId: "raw-pool-name", name: "raw-pool-name" });
    const coordinatorWith = (overrides: Partial<OmoDagProjectionSubagent>) =>
      subagent({
        workflow: { phases: [], agents: [], graph: baseGraph },
        ...overrides,
      });

    const workflowNamed = deriveOmoDagRuns([
      coordinatorWith({
        workflow: { name: "Review auth", phases: [], agents: [], graph: baseGraph },
        title: "Coordinator title",
        prompt: "x".repeat(2_000),
      }),
    ])[0];
    expect(workflowNamed).toMatchObject({ name: "raw-pool-name", displayTitle: "Review auth" });

    const phaseNamed = deriveOmoDagRuns([
      coordinatorWith({
        workflow: {
          phases: [
            { index: 1, title: "Verify" },
            { index: 0, title: "Inspect" },
          ],
          agents: [],
          graph: baseGraph,
        },
        title: "Coordinator title",
      }),
    ])[0];
    expect(phaseNamed?.displayTitle).toBe("Inspect");

    const coordinatorNamed = deriveOmoDagRuns([
      coordinatorWith({ title: "Fix login flow", prompt: "x".repeat(2_000) }),
    ])[0];
    expect(coordinatorNamed?.displayTitle).toBe("Fix login flow");

    const descriptionNamed = deriveOmoDagRuns([
      coordinatorWith({ title: "task", prompt: "Inspect auth flow" }),
    ])[0];
    expect(descriptionNamed?.displayTitle).toBe("Inspect auth flow");

    const genericPromptOnly = deriveOmoDagRuns([
      coordinatorWith({ title: "task", prompt: "x".repeat(2_000) }),
    ])[0];
    expect(genericPromptOnly?.name).toBe("raw-pool-name");
    expect(genericPromptOnly?.displayTitle).toBeUndefined();

    const descriptiveGraph = graph({ runId: "dag-1", name: "Mass ULW" });
    const descriptiveGraphNamed = deriveOmoDagRuns([
      subagent({ workflow: { phases: [], agents: [], graph: descriptiveGraph } }),
    ])[0];
    expect(descriptiveGraphNamed).toMatchObject({ name: "Mass ULW", displayTitle: "Mass ULW" });
  });

  it("uses an OMP phase or description over raw graph IDs and leaves raw-only runs untitled", () => {
    const ompGraph = graph({ runId: "trd-review", name: "trd-review" });
    const rawCoordinator = {
      driver: ompDriver,
      providerInstanceId: ompProviderInstanceId,
      title: "Subagent: trd-review",
      taskTarget: "trd-review",
      prompt: "trd-review",
    };

    const [withPhase] = deriveOmoDagRuns([
      subagent({
        ...rawCoordinator,
        workflow: {
          name: "trd-review",
          phases: [{ index: 0, title: "Review auth changes" }],
          agents: [],
          graph: ompGraph,
        },
      }),
    ]);
    expect(withPhase).toMatchObject({
      id: "coordinator:trd-review",
      name: "trd-review",
      displayTitle: "Review auth changes",
    });

    const [withTitle] = deriveOmoDagRuns([
      subagent({
        ...rawCoordinator,
        title: "Review auth changes",
        workflow: { name: "trd-review", phases: [], agents: [], graph: ompGraph },
      }),
    ]);
    expect(withTitle).toMatchObject({ name: "trd-review", displayTitle: "Review auth changes" });

    const [rawOnly] = deriveOmoDagRuns([
      subagent({
        ...rawCoordinator,
        workflow: { name: "trd-review", phases: [], agents: [], graph: ompGraph },
      }),
    ]);
    expect(rawOnly?.name).toBe("trd-review");
    expect(rawOnly?.displayTitle).toBeUndefined();
  });

  it("uses the coordinator turn for turnId and derives terminal durations from graph timestamps", () => {
    const completedGraph = graph({
      runId: "graph-run",
      status: "completed",
      createdAt: 100,
      updatedAt: 450,
    });
    const [completed] = deriveOmoDagRuns([
      subagent({
        runId: RunId.make("turn-7"),
        workflow: { phases: [], agents: [], graph: completedGraph },
      }),
    ]);
    expect(completed).toMatchObject({
      runId: "graph-run",
      turnId: "turn-7",
      durationMs: 350,
    });

    const [running] = deriveOmoDagRuns([
      subagent({
        runId: null,
        workflow: {
          phases: [],
          agents: [],
          graph: graph({ runId: "running-run", status: "running", createdAt: 100, updatedAt: 450 }),
        },
      }),
    ]);
    expect(running?.turnId).toBeNull();
    expect(running?.durationMs).toBeUndefined();
  });

  it("maps every node state to its overview filter category", () => {
    const cases = [
      ["pending", "waiting"],
      ["blocked", "waiting"],
      ["scheduled", "waiting"],
      ["paused", "waiting"],
      ["running", "running"],
      ["completed", "completed"],
      ["failed", "failed"],
      ["cancelled", "cancelled"],
      ["skipped", "skipped"],
    ] as const;
    for (const [state, expected] of cases) {
      expect(omoDagNodeCategory(state)).toBe(expected);
    }
    expect(omoDagCounts([])).toEqual({
      total: 0,
      running: 0,
      waiting: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      skipped: 0,
    });
  });

  it.each(["omo", "omp"] as const)(
    "reconstructs one deduplicated %s run from older history and current rounds",
    (driver) => {
      const driverKind = ProviderDriverKind.make(driver);
      const instance = driver === "omo" ? providerInstanceId : ompProviderInstanceId;
      const currentGraph = graph({
        runId: "round-graph",
        generation: 3,
        lastSeq: 12,
        updatedAt: 600,
        status: "running",
        name: "Round graph",
      });
      const olderGraph = graph({
        runId: "round-graph",
        generation: 2,
        lastSeq: 8,
        updatedAt: 400,
        status: "running",
        name: "Round graph",
      });
      const currentCoordinator = subagent({
        id: NodeId.make("current-coordinator"),
        driver: driverKind,
        providerInstanceId: instance,
        runId: RunId.make("turn-2"),
        workflow: { name: "Round graph", phases: [], agents: [], graph: currentGraph },
      });
      const olderCoordinator = subagent({
        id: NodeId.make("older-coordinator"),
        driver: driverKind,
        providerInstanceId: instance,
        runId: RunId.make("turn-1"),
        workflow: { name: "Round graph", phases: [], agents: [], graph: olderGraph },
      });
      const currentWorker = subagent({
        id: NodeId.make("current-worker"),
        driver: driverKind,
        providerInstanceId: instance,
        nativeTaskRef: nativeRef("task-build", driverKind),
        status: "running",
        model: `${driver}/current`,
        progress: "Current round",
      });
      const olderWorker = subagent({
        id: NodeId.make("older-worker"),
        driver: driverKind,
        providerInstanceId: instance,
        nativeTaskRef: nativeRef("task-build", driverKind),
        status: "failed",
        result: "Old round failure",
        model: `${driver}/stale`,
      });
      const projection = mergeOlderSubagentsIntoProjection(
        { ...v2Projection, subagents: [currentCoordinator, currentWorker] },
        [olderCoordinator, olderWorker],
      );
      const runs = deriveOmoDagRuns(projection.subagents);

      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        id: "current-coordinator:round-graph",
        generation: 3,
        lastSeq: 12,
        turnId: "turn-2",
        status: "running",
      });
      expect(runs[0]?.nodes[1]).toMatchObject({
        id: "build",
        subagentId: "current-worker",
        model: `${driver}/current`,
        progress: "Current round",
      });
    },
  );
});
