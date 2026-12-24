import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2WorkflowGraph,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { OmoDagGraphNode, OmoDagRun } from "@t3tools/client-runtime/state/omoDag";

import {
  omoDagDependentImpact,
  resolveOmoDagDownstreamLinks,
  resolveOmoDagUpstreamLinks,
} from "./OmoDagPanel.overview.logic";

const threadId = ThreadId.make("parent-thread");
const providerInstanceId = ProviderInstanceId.make("omo-native");
const driver = ProviderDriverKind.make("omo");

type NodeOptions = {
  readonly id: string;
  readonly label?: string;
  readonly state?: OmoDagGraphNode["state"];
  readonly upstreamTask?: { readonly runId: string; readonly nodeId: string };
};

function node(options: NodeOptions): OmoDagGraphNode {
  return {
    id: options.id,
    label: options.label ?? options.id,
    prompt: "",
    state: options.state ?? "pending",
    attempt: 1,
    ...(options.upstreamTask === undefined ? {} : { upstreamTask: options.upstreamTask }),
  };
}

type RunOptions = {
  readonly id: string;
  readonly runId?: string;
  readonly parentSessionId?: string;
  readonly parentThreadId?: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly driver?: typeof driver;
  readonly turnId?: string | null;
  readonly status?: OrchestrationV2WorkflowGraph["status"];
  readonly nodes: ReadonlyArray<OmoDagGraphNode>;
  readonly edges?: OrchestrationV2WorkflowGraph["edges"];
};

function run(options: RunOptions): OmoDagRun {
  const runId = options.runId ?? options.id;
  return {
    schemaVersion: 1,
    runId,
    parentSessionId: options.parentSessionId ?? "native-session",
    generation: 1,
    lastSeq: 1,
    name: options.id,
    status: options.status ?? "running",
    createdAt: 100,
    updatedAt: 200,
    nodes: options.nodes,
    edges: options.edges ?? [],
    waves: [],
    id: options.id,
    coordinatorId: NodeId.make(options.id),
    parentThreadId: options.parentThreadId ?? threadId,
    providerInstanceId: options.providerInstanceId ?? providerInstanceId,
    driver: options.driver ?? driver,
    turnId: options.turnId ?? null,
  };
}

describe("resolveOmoDagDownstreamLinks", () => {
  it("returns explicit inverse links for nodes in the same provider session and thread", () => {
    const upstream = run({
      id: "upstream",
      runId: "pool-a",
      nodes: [node({ id: "research", label: "Research" })],
    });
    const downstream = run({
      id: "downstream",
      runId: "pool-b",
      nodes: [
        node({
          id: "build",
          label: "Build",
          upstreamTask: { runId: "pool-a", nodeId: "research" },
        }),
      ],
    });

    const links = resolveOmoDagDownstreamLinks(upstream, [upstream, downstream]);

    expect(links).toHaveLength(1);
    expect(links[0]?.sourceNode.id).toBe("research");
    expect(links[0]?.dependentRun.id).toBe("downstream");
    expect(links[0]?.dependentNode.id).toBe("build");

    const inverse = resolveOmoDagUpstreamLinks(downstream, [upstream, downstream]);
    expect(inverse).toHaveLength(1);
    expect(inverse[0]?.sourceRun.id).toBe("upstream");
    expect(inverse[0]?.sourceNode.id).toBe("research");
  });

  it("does not infer links for independent runs", () => {
    const first = run({ id: "first", runId: "pool-a", nodes: [node({ id: "one" })] });
    const second = run({ id: "second", runId: "pool-b", nodes: [node({ id: "two" })] });

    expect(resolveOmoDagDownstreamLinks(first, [first, second])).toEqual([]);
    expect(resolveOmoDagDownstreamLinks(second, [first, second])).toEqual([]);
    expect(omoDagDependentImpact(first, [first, second])).toEqual({
      dependentNodes: 0,
      dependentRuns: 0,
    });
  });

  it("ignores ambiguous references and scope mismatches", () => {
    const firstCandidate = run({
      id: "candidate-1",
      runId: "pool-a",
      nodes: [node({ id: "research" })],
    });
    const secondCandidate = run({
      id: "candidate-2",
      runId: "pool-a",
      nodes: [node({ id: "research" })],
    });
    const ambiguousDependent = run({
      id: "ambiguous",
      runId: "pool-b",
      nodes: [node({ id: "build", upstreamTask: { runId: "pool-a", nodeId: "research" } })],
    });

    expect(
      resolveOmoDagDownstreamLinks(firstCandidate, [
        firstCandidate,
        secondCandidate,
        ambiguousDependent,
      ]),
    ).toEqual([]);
    expect(
      resolveOmoDagUpstreamLinks(ambiguousDependent, [
        firstCandidate,
        secondCandidate,
        ambiguousDependent,
      ]),
    ).toEqual([]);

    const otherThread = run({
      id: "other-thread",
      runId: "pool-c",
      parentThreadId: ThreadId.make("other-thread"),
      nodes: [node({ id: "build", upstreamTask: { runId: "pool-a", nodeId: "research" } })],
    });
    const otherSession = run({
      id: "other-session",
      runId: "pool-d",
      parentSessionId: "other-session",
      nodes: [node({ id: "build", upstreamTask: { runId: "pool-a", nodeId: "research" } })],
    });
    expect(
      resolveOmoDagDownstreamLinks(firstCandidate, [firstCandidate, otherThread, otherSession]),
    ).toEqual([]);
  });

  it("keeps links to hidden, filtered, and historical runs resolved from all runs", () => {
    const historicalSource = run({
      id: "historical-source",
      runId: "pool-a",
      turnId: "turn-1",
      status: "completed",
      nodes: [node({ id: "research", state: "completed" })],
    });
    const completedDependent = run({
      id: "completed-dependent",
      runId: "pool-b",
      turnId: null,
      status: "completed",
      nodes: [
        node({
          id: "build",
          state: "completed",
          upstreamTask: { runId: "pool-a", nodeId: "research" },
        }),
      ],
    });
    const activeRun = run({
      id: "active",
      runId: "pool-c",
      turnId: "turn-2",
      nodes: [node({ id: "other" })],
    });
    const allRuns = [historicalSource, completedDependent, activeRun];
    const visibleRuns = allRuns.filter(
      (candidate) => candidate.status !== "completed" && candidate.turnId === "turn-2",
    );

    expect(resolveOmoDagDownstreamLinks(historicalSource, visibleRuns)).toEqual([]);
    const links = resolveOmoDagDownstreamLinks(historicalSource, allRuns);
    expect(links).toHaveLength(1);
    expect(links[0]?.dependentRun.id).toBe("completed-dependent");
  });

  it("counts total dependent impact across multiple hops without cycles", () => {
    const source = run({
      id: "source",
      runId: "pool-a",
      nodes: [node({ id: "research" }), node({ id: "design" })],
    });
    const middle = run({
      id: "middle",
      runId: "pool-b",
      nodes: [
        node({
          id: "build",
          upstreamTask: { runId: "pool-a", nodeId: "research" },
        }),
        node({
          id: "verify",
          upstreamTask: { runId: "pool-a", nodeId: "design" },
        }),
      ],
    });
    const leaf = run({
      id: "leaf",
      runId: "pool-c",
      nodes: [
        node({ id: "ship", upstreamTask: { runId: "pool-b", nodeId: "build" } }),
        node({ id: "cycle", upstreamTask: { runId: "pool-c", nodeId: "ship" } }),
      ],
    });
    const runs = [source, middle, leaf];

    const links = resolveOmoDagDownstreamLinks(source, runs);
    expect(
      links.map(({ sourceNode, dependentRun, dependentNode }) => ({
        sourceNode: sourceNode.id,
        dependentRun: dependentRun.id,
        dependentNode: dependentNode.id,
      })),
    ).toEqual(
      expect.arrayContaining([
        { sourceNode: "research", dependentRun: "middle", dependentNode: "build" },
        { sourceNode: "design", dependentRun: "middle", dependentNode: "verify" },
      ]),
    );
    expect(links).toHaveLength(2);
    expect(omoDagDependentImpact(source, runs)).toEqual({
      dependentNodes: 3,
      dependentRuns: 2,
    });
  });

  it("does not count downstream pools reached only through an unrelated sibling node", () => {
    const source = run({
      id: "source",
      runId: "pool-a",
      nodes: [node({ id: "research" })],
    });
    const middle = run({
      id: "middle",
      runId: "pool-b",
      nodes: [
        node({ id: "node1", upstreamTask: { runId: "pool-a", nodeId: "research" } }),
        node({ id: "node2" }),
      ],
    });
    const leaf = run({
      id: "leaf",
      runId: "pool-c",
      nodes: [node({ id: "ship", upstreamTask: { runId: "pool-b", nodeId: "node2" } })],
    });
    const runs = [source, middle, leaf];

    expect(omoDagDependentImpact(source, runs)).toEqual({
      dependentNodes: 1,
      dependentRuns: 1,
    });
  });

  it("counts downstream pools reached through concrete within-pool graph edges", () => {
    const source = run({
      id: "source",
      runId: "pool-a",
      nodes: [node({ id: "research" })],
    });
    const middle = run({
      id: "middle",
      runId: "pool-b",
      nodes: [
        node({ id: "node1", upstreamTask: { runId: "pool-a", nodeId: "research" } }),
        node({ id: "node2" }),
      ],
      edges: [{ from: "node1", to: "node2" }],
    });
    const leaf = run({
      id: "leaf",
      runId: "pool-c",
      nodes: [node({ id: "ship", upstreamTask: { runId: "pool-b", nodeId: "node2" } })],
    });
    const runs = [source, middle, leaf];

    expect(omoDagDependentImpact(source, runs)).toEqual({
      dependentNodes: 3,
      dependentRuns: 2,
    });
  });
});
