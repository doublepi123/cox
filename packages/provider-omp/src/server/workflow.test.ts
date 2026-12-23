import { OrchestrationV2SubagentWorkflow, OrchestrationV2WorkflowGraph } from "@t3tools/contracts";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { ompRecord } from "./framing.ts";
import { OmpWorkflow, parseOmpWorkpoolPrompt } from "./workflow.ts";

const decodeGraph = Schema.decodeUnknownSync(OrchestrationV2WorkflowGraph);
const decodeWorkflow = Schema.decodeUnknownSync(OrchestrationV2SubagentWorkflow);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

function expectBoundedText(value: string | undefined, maxBytes: number): number {
  if (value === undefined) throw new Error("Expected bounded text");
  const bytes = utf8Encoder.encode(value).byteLength;
  expect(bytes).toBeLessThanOrEqual(maxBytes);
  expect(bytes).toBeGreaterThan(maxBytes - 4);
  expect(utf8Decoder.decode(utf8Encoder.encode(value))).toBe(value);
  expect(value).not.toContain("\uFFFD");
  return bytes;
}

function workpoolPrompt(pool: string, batch: string, items: ReadonlyArray<string>): string {
  return [
    `<workpool pool="${pool}" batch="${batch}">`,
    `You are a worker in pool \`${pool}\`. Complete every item below in order.`,
    ...items.flatMap((item, index) => [`## Item ${index + 1}`, item, ""]),
    "</workpool>",
  ].join("\n");
}

function batchCard(
  pool: string,
  agentId: string,
  batch: string,
  items: ReadonlyArray<string>,
): PiRpcRecord {
  return {
    type: "irc_message",
    message: {
      role: "custom",
      customType: "irc:workpool",
      details: {
        pool,
        from: `pool:${pool}`,
        to: agentId,
        body: workpoolPrompt(pool, batch, items),
        mode: "batch",
      },
    },
  };
}

function lifecycle(
  id: string,
  status: "started" | "completed" | "failed" | "aborted",
  extra?: Record<string, unknown>,
): PiRpcRecord {
  return {
    type: "subagent_lifecycle",
    payload: { id, agent: "worker", index: 0, status, ...extra },
  };
}

function progress(
  id: string,
  fields: Record<string, unknown>,
  extra?: Record<string, unknown>,
): PiRpcRecord {
  return {
    type: "subagent_progress",
    payload: {
      id,
      agent: "worker",
      ...extra,
      progress: { id, status: "running", ...fields },
    },
  };
}

function childEvent(id: string, event: Record<string, unknown>): PiRpcRecord {
  return { type: "subagent_event", payload: { id, event } };
}

function asyncResult(content: string, jobs: ReadonlyArray<Record<string, unknown>>): PiRpcRecord {
  return {
    type: "message_end",
    message: {
      role: "custom",
      customType: "async-result",
      content,
      details: { jobs },
    },
  };
}

function coordinatorsOf(
  workflow: OmpWorkflow,
  nativeThreadId = "/parent",
): ReadonlyArray<{
  readonly coordinator: PiRpcRecord;
  readonly workflow: OrchestrationV2SubagentWorkflow;
  readonly graph: OrchestrationV2WorkflowGraph;
}> {
  const results = workflow.snapshotResults(nativeThreadId).map((value) => ompRecord(value));
  return results
    .filter((value) => ompRecord(ompRecord(value.workflow).graph).schemaVersion === 1)
    .map((coordinator) => {
      const workflowRecord = ompRecord(coordinator.workflow);
      return {
        coordinator,
        workflow: decodeWorkflow(workflowRecord),
        graph: decodeGraph(ompRecord(workflowRecord.graph)),
      };
    });
}

function onlyCoordinator(
  workflow: OmpWorkflow,
  nativeThreadId = "/parent",
): {
  readonly coordinator: PiRpcRecord;
  readonly workflow: OrchestrationV2SubagentWorkflow;
  readonly graph: OrchestrationV2WorkflowGraph;
} {
  const entries = coordinatorsOf(workflow, nativeThreadId);
  if (entries.length !== 1) throw new Error(`Expected one coordinator, got ${entries.length}`);
  const entry = entries[0];
  if (entry === undefined) throw new Error("Missing workflow coordinator");
  return entry;
}

function onlyUntruncatedCoordinator(
  workflow: OmpWorkflow,
  nativeThreadId = "/parent",
): {
  readonly coordinator: PiRpcRecord;
  readonly workflow: OrchestrationV2SubagentWorkflow;
  readonly graph: OrchestrationV2WorkflowGraph;
} {
  const entry = onlyCoordinator(workflow, nativeThreadId);
  expect(entry.graph.truncated).toBeUndefined();
  expect(encodeJson(entry.coordinator.messages)).not.toContain("[truncated]");
  return entry;
}

describe("OMP native Workpool/Workflowz graph", () => {
  it("parses workpool prompt envelopes with pool, batch and ordered items", () => {
    const prompt = [
      "Complete assignment thoroughly:",
      "",
      workpoolPrompt("review", "review-1-b1", ["Inspect auth", "Inspect billing"]),
    ].join("\n");
    expect(parseOmpWorkpoolPrompt(prompt)).toEqual({
      pool: "review",
      batch: "review-1-b1",
      items: [
        { index: 1, text: "Inspect auth" },
        { index: 2, text: "Inspect billing" },
      ],
    });
    expect(parseOmpWorkpoolPrompt("plain task")).toBeUndefined();
    expect(parseOmpWorkpoolPrompt('<workpool pool=""></workpool>')).toBeUndefined();
  });

  it("projects parallel pool batches with task links, waves and no duplicate coordinator updates", () => {
    const workflow = new OmpWorkflow();
    const auth = workpoolPrompt("review", "review-1-b1", ["Inspect auth"]);
    const billing = workpoolPrompt("review", "review-2-b1", ["Inspect billing"]);
    expect(
      workflow.observe(batchCard("review", "review-1", "review-1-b1", ["Inspect auth"]), 200),
    ).toBe(true);
    expect(
      workflow.observe(batchCard("review", "review-2", "review-2-b1", ["Inspect billing"]), 210),
    ).toBe(true);
    expect(workflow.observe(lifecycle("review-1", "started"), 220)).toBe(false);
    expect(workflow.observe(lifecycle("review-2", "started"), 221)).toBe(false);
    expect(
      workflow.observe(
        progress(
          "review-1",
          { stage: "Tracing auth", resolvedModelIdentity: "router/reviewer" },
          { assignment: auth, task: auth, sessionFile: "/review-1" },
        ),
        300,
      ),
    ).toBe(true);
    expect(
      workflow.observe(
        progress(
          "review-2",
          { stage: "Tracing billing", resolvedModelIdentity: "router/reviewer" },
          { assignment: billing, task: billing, sessionFile: "/review-2" },
        ),
        310,
      ),
    ).toBe(true);
    const beforeDuplicate = onlyCoordinator(workflow);
    expect(beforeDuplicate.workflow).toMatchObject({
      phases: [],
      agents: [],
      runHandles: { runId: "review" },
    });
    expect(beforeDuplicate.coordinator).toMatchObject({
      nativeTaskId: "/parent/workpool:review",
      taskRef: "review",
      agent: "review",
      task: "review",
      status: "running",
      finished: false,
      stopReason: "stop",
    });
    expect(beforeDuplicate.coordinator.taskRef).not.toBe("review-1");
    expect(beforeDuplicate.coordinator.taskRef).not.toBe("review-2");
    expect(beforeDuplicate.graph).toMatchObject({
      schemaVersion: 1,
      runId: "review",
      parentSessionId: "/parent",
      generation: 1,
      name: "review",
      status: "running",
      edges: [],
      waves: [{ index: 0, nodeIds: ["review-1-b1", "review-2-b1"] }],
    });
    expect(beforeDuplicate.graph.nodes).toMatchObject([
      {
        id: "review-1-b1",
        taskId: "review-1",
        state: "running",
        attempt: 1,
        model: "router/reviewer",
        progress: "Tracing auth",
        startedAt: 200,
      },
      {
        id: "review-2-b1",
        taskId: "review-2",
        state: "running",
        attempt: 1,
        model: "router/reviewer",
        progress: "Tracing billing",
        startedAt: 210,
      },
    ]);
    expect(beforeDuplicate.graph.nodes[0]?.prompt).toContain("Inspect auth");
    expect(
      workflow.observe(
        progress(
          "review-1",
          { stage: "Tracing auth", resolvedModelIdentity: "router/reviewer" },
          { assignment: auth, task: auth, sessionFile: "/review-1" },
        ),
        310,
      ),
    ).toBe(false);
    const afterDuplicate = onlyCoordinator(workflow);
    expect(afterDuplicate.graph.lastSeq).toBe(beforeDuplicate.graph.lastSeq);
    expect(afterDuplicate.graph.updatedAt).toBe(beforeDuplicate.graph.updatedAt);
    expect(workflow.snapshotResults("/parent")).toHaveLength(1);
    expect(
      workflow.observe(
        asyncResult(
          [
            "Pool `review` · agent `review-1` · batch `review-1-b1` completed (1 item(s)):",
            "- [review#1] completed — Inspect auth",
            "Transcript: history://review-1 · full output: agent://review-1",
          ].join("\n"),
          [{ jobId: "review-1-b1", type: "task", status: "completed", agentId: "review-1" }],
        ),
        400,
      ),
    ).toBe(true);
    expect(workflow.observe(lifecycle("review-2", "completed"), 410)).toBe(true);
    expect(workflow.observe(lifecycle("review-1", "completed"), 420)).toBe(false);
    const completed = onlyCoordinator(workflow);
    expect(completed.graph.status).toBe("completed");
    expect(completed.graph.nodes.map((node) => node.state)).toEqual(["completed", "completed"]);
    expect(completed.graph.nodes.map((node) => node.completedAt)).toEqual([400, 410]);
    expect(completed.coordinator).toMatchObject({
      status: "completed",
      finished: true,
      stopReason: "stop",
    });
    expect(workflow.snapshotResults("/parent")).toHaveLength(1);
  });

  it("keeps four-batch graphs complete and untruncated when an assignment is clipped to 4096 UTF-8 bytes", () => {
    const workflow = new OmpWorkflow();
    const oversizedItem = "🧪".repeat(1200);
    workflow.observe(batchCard("review", "review-1", "review-1-b1", ["Inspect auth"]), 100);
    workflow.observe(batchCard("review", "review-2", "review-2-b1", ["Inspect billing"]), 110);
    workflow.observe(batchCard("review", "review-3", "review-3-b1", ["Inspect sessions"]), 120);
    workflow.observe(batchCard("review", "review-4", "review-4-b1", [oversizedItem]), 130);
    workflow.observe(lifecycle("review-1", "started"), 140);
    workflow.observe(lifecycle("review-2", "started"), 141);
    workflow.observe(lifecycle("review-3", "started"), 142);
    workflow.observe(lifecycle("review-4", "started"), 143);
    workflow.observe(lifecycle("review-1", "completed"), 300);
    workflow.observe(lifecycle("review-2", "completed"), 301);
    const entry = onlyUntruncatedCoordinator(workflow);
    expect(entry.graph.status).toBe("running");
    expect(entry.graph.nodes.map((node) => node.id)).toEqual([
      "review-1-b1",
      "review-2-b1",
      "review-3-b1",
      "review-4-b1",
    ]);
    expect(entry.graph.nodes.map((node) => node.state)).toEqual([
      "completed",
      "completed",
      "running",
      "running",
    ]);
    const prompt = entry.graph.nodes[3]?.prompt;
    expectBoundedText(prompt, 4_096);
    expect(prompt).toContain("## Item 1\n🧪");
    expect(prompt?.endsWith("🧪")).toBe(true);
    expect(prompt).not.toContain(oversizedItem);
    expect(encodeJson(entry.coordinator.messages)).toContain(
      "review: running (2 completed, 2 running)",
    );
  });

  it.each(["progress", "model", "retry", "failure"] as const)(
    "independently bounds oversized %s text without marking the graph truncated",
    (kind) => {
      const workflow = new OmpWorkflow();
      const oversized = "界".repeat(700);
      workflow.observe(batchCard("audit", "audit-1", "audit-1-b1", ["Audit"]), 100);
      workflow.observe(lifecycle("audit-1", "started"), 110);
      if (kind === "failure") {
        workflow.observe(
          asyncResult(
            [
              "Pool `audit` · agent `audit-1` · batch `audit-1-b1` failed (1 item(s)):",
              "- [audit#1] failed — Audit",
              oversized,
              "Transcript: history://audit-1 · full output: agent://audit-1",
            ].join("\n"),
            [{ jobId: "audit-1-b1", type: "task", status: "failed", agentId: "audit-1" }],
          ),
          200,
        );
      } else {
        const fields =
          kind === "progress"
            ? { stage: oversized }
            : kind === "model"
              ? { resolvedModelIdentity: oversized }
              : {
                  retryState: {
                    attempt: 1,
                    maxAttempts: 3,
                    delayMs: 100,
                    errorMessage: oversized,
                  },
                };
        workflow.observe(progress("audit-1", fields), 200);
      }
      const entry = onlyUntruncatedCoordinator(workflow);
      const node = entry.graph.nodes[0]!;
      if (kind === "progress") {
        expect(expectBoundedText(node.progress, 512)).toBe(510);
        expect(node.state).toBe("running");
        expect(node.model).toBeUndefined();
        expect(node.lastError).toBeUndefined();
      } else if (kind === "model") {
        expect(expectBoundedText(node.model, 256)).toBe(255);
        expect(node.state).toBe("running");
        expect(node.progress).toBeUndefined();
        expect(node.lastError).toBeUndefined();
      } else {
        expect(node.lastError?.code).toBe(kind === "retry" ? "auto_retry" : "batch_failed");
        expect(expectBoundedText(node.lastError?.message, 1_024)).toBe(1_023);
        expect(node.state).toBe(kind === "failure" ? "failed" : "running");
        expect(node.model).toBeUndefined();
      }
    },
  );

  it("keeps unrelated pools as independent runs, chains reused workers only within a pool and ignores agent mentions", () => {
    const workflow = new OmpWorkflow();
    workflow.observe(batchCard("alpha", "alpha-1", "alpha-1-b1", ["Inspect agent://beta-1"]), 100);
    workflow.observe(batchCard("beta", "beta-1", "beta-1-b1", ["Inspect beta"]), 110);
    workflow.observe(batchCard("beta", "beta-1", "beta-1-b2", ["Inspect beta again"]), 120);
    workflow.observe(batchCard("gamma", "alpha-1", "alpha-1-b1", ["Cross-pool reuse"]), 130);
    const all = coordinatorsOf(workflow);
    expect(all.map((entry) => entry.coordinator.taskRef)).toEqual(["alpha", "beta", "gamma"]);
    expect(all.map((entry) => entry.graph.nodes.map((node) => node.id))).toEqual([
      ["alpha-1-b1"],
      ["beta-1-b1", "beta-1-b2"],
      ["alpha-1-b1"],
    ]);
    const alpha = all[0];
    const beta = all[1];
    const gamma = all[2];
    expect(alpha?.graph.edges).toEqual([]);
    expect(beta?.graph.edges).toEqual([{ from: "beta-1-b1", to: "beta-1-b2" }]);
    expect(beta?.graph.waves).toEqual([
      { index: 0, nodeIds: ["beta-1-b1"] },
      { index: 1, nodeIds: ["beta-1-b2"] },
    ]);
    expect(gamma?.graph.edges).toEqual([]);
    expect(gamma?.graph.waves).toEqual([{ index: 0, nodeIds: ["alpha-1-b1"] }]);
  });

  it("links a batch to its parentToolCallId owner inside the same pool", () => {
    const workflow = new OmpWorkflow();
    const childPrompt = workpoolPrompt("work", "child-1-b1", ["Verify fixture"]);
    workflow.observe(batchCard("work", "root-1", "root-1-b1", ["Coordinate children"]), 100);
    workflow.observe(batchCard("work", "child-1", "child-1-b1", ["Verify fixture"]), 110);
    workflow.observe(lifecycle("root-1", "started"), 115);
    workflow.observe(
      childEvent("root-1", {
        type: "tool_execution_start",
        toolCallId: "tool-task-1",
        toolName: "task",
      }),
      120,
    );
    workflow.observe(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        { assignment: childPrompt, parentToolCallId: "tool-task-1", sessionFile: "/child-1" },
      ),
      130,
    );
    const graph = onlyCoordinator(workflow).graph;
    expect(graph.nodes.map((node) => [node.id, node.taskId])).toEqual([
      ["root-1-b1", "root-1"],
      ["child-1-b1", "child-1"],
    ]);
    expect(graph.edges).toEqual([{ from: "root-1-b1", to: "child-1-b1" }]);
    expect(graph.nodes.map((node) => node.upstreamTask)).toEqual([undefined, undefined]);
    expect(graph.waves).toEqual([
      { index: 0, nodeIds: ["root-1-b1"] },
      { index: 1, nodeIds: ["child-1-b1"] },
    ]);
  });

  it("exports verified cross-pool parent tool calls as node upstreamTask without touching same-pool edges", () => {
    const workflow = new OmpWorkflow();
    const childPrompt = workpoolPrompt("child", "shared-b1", ["Implement fixture"]);
    workflow.observe(batchCard("parent", "parent-1", "shared-b1", ["Coordinate fixture"]), 100);
    workflow.observe(batchCard("child", "child-1", "shared-b1", ["Implement fixture"]), 110);
    workflow.observe(lifecycle("parent-1", "started"), 115);
    workflow.observe(
      childEvent("parent-1", {
        type: "tool_execution_start",
        toolCallId: "shared-tool",
        toolName: "task",
      }),
      120,
    );
    workflow.observe(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        { assignment: childPrompt, parentToolCallId: "shared-tool", sessionFile: "/child-1" },
      ),
      130,
    );
    const all = coordinatorsOf(workflow);
    expect(all.map((entry) => entry.coordinator.taskRef)).toEqual(["parent", "child"]);
    const parent = all[0];
    const child = all[1];
    expect(parent?.graph.nodes.map((node) => node.id)).toEqual(["shared-b1"]);
    expect(parent?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    expect(parent?.graph.edges).toEqual([]);
    expect(child?.graph.nodes.map((node) => node.id)).toEqual(["shared-b1"]);
    expect(child?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "parent",
      nodeId: "shared-b1",
    });
    expect(child?.graph.edges).toEqual([]);
    expect(child?.graph.waves).toEqual([{ index: 0, nodeIds: ["shared-b1"] }]);
  });

  it("does not infer cross-pool upstreamTask from order, titles, worker reuse or unknown tool calls", () => {
    const workflow = new OmpWorkflow();
    const prompt = workpoolPrompt("child", "shared-b1", ["Inspect fixture"]);
    workflow.observe(batchCard("parent", "worker-1", "shared-b1", ["Inspect fixture"]), 100);
    workflow.observe(lifecycle("worker-1", "started"), 110);
    workflow.observe(
      childEvent("worker-1", {
        type: "tool_execution_start",
        toolCallId: "parent-tool",
        toolName: "task",
      }),
      115,
    );
    workflow.observe(batchCard("child", "worker-1", "shared-b1", ["Inspect fixture"]), 120);
    workflow.observe(
      progress(
        "worker-1",
        { status: "running", task: prompt },
        { assignment: prompt, sessionFile: "/child" },
      ),
      130,
    );
    const before = coordinatorsOf(workflow);
    expect(before.map((entry) => entry.coordinator.taskRef)).toEqual(["parent", "child"]);
    expect(before[0]?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    expect(before[1]?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    workflow.observe(
      progress(
        "worker-1",
        { status: "running", task: prompt },
        { assignment: prompt, parentToolCallId: "unknown-tool", sessionFile: "/child" },
      ),
      140,
    );
    const after = coordinatorsOf(workflow);
    expect(after[1]?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    expect(after[1]?.graph.edges).toEqual([]);
  });

  it("keeps verified cross-pool provenance when a tool call ID is later reused and rejects forward ownership", () => {
    const workflow = new OmpWorkflow();
    const childPrompt = workpoolPrompt("child", "child-b1", ["Verify fixture"]);
    workflow.observe(batchCard("parent", "parent-1", "parent-b1", ["Coordinate"]), 100);
    workflow.observe(batchCard("child", "child-1", "child-b1", ["Verify fixture"]), 110);
    workflow.observe(lifecycle("parent-1", "started"), 115);
    workflow.observe(
      childEvent("parent-1", {
        type: "tool_execution_start",
        toolCallId: "reused-tool",
        toolName: "task",
      }),
      120,
    );
    workflow.observe(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        { assignment: childPrompt, parentToolCallId: "reused-tool", sessionFile: "/child-1" },
      ),
      130,
    );
    const linked = coordinatorsOf(workflow);
    expect(linked[1]?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "parent",
      nodeId: "parent-b1",
    });
    const linkedSeq = linked[1]?.graph.lastSeq;
    workflow.observe(batchCard("other", "other-1", "other-b1", ["Later owner"]), 140);
    workflow.observe(lifecycle("other-1", "started"), 145);
    expect(
      workflow.observe(
        childEvent("other-1", {
          type: "tool_execution_start",
          toolCallId: "reused-tool",
          toolName: "task",
        }),
        150,
      ),
    ).toBe(false);
    const afterReuse = coordinatorsOf(workflow);
    expect(afterReuse[1]?.graph.nodes[0]?.id).toBe("child-b1");
    expect(afterReuse[1]?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "parent",
      nodeId: "parent-b1",
    });
    expect(afterReuse[1]?.graph.lastSeq).toBe(linkedSeq);

    const forward = new OmpWorkflow();
    const forwardPrompt = workpoolPrompt("early", "early-b1", ["Early"]);
    forward.observe(batchCard("early", "early-1", "early-b1", ["Early"]), 100);
    forward.observe(
      progress(
        "early-1",
        { status: "running", task: forwardPrompt },
        { assignment: forwardPrompt, parentToolCallId: "future-tool", sessionFile: "/early-1" },
      ),
      110,
    );
    const earlyBefore = coordinatorsOf(forward)[0];
    expect(earlyBefore?.graph.nodes[0]?.id).toBe("early-b1");
    expect(earlyBefore?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    forward.observe(batchCard("late-parent", "late-1", "late-b1", ["Late"]), 120);
    forward.observe(lifecycle("late-1", "started"), 125);
    expect(
      forward.observe(
        childEvent("late-1", {
          type: "tool_execution_start",
          toolCallId: "future-tool",
          toolName: "task",
        }),
        130,
      ),
    ).toBe(false);
    const forwardEntries = coordinatorsOf(forward);
    expect(forwardEntries[0]?.graph.nodes[0]?.id).toBe("early-b1");
    expect(forwardEntries[0]?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    expect(forwardEntries[0]?.graph.lastSeq).toBe(earlyBefore?.graph.lastSeq);
  });

  it("keeps a verified parent bound to its original owner when another earlier batch reports the same tool call ID", () => {
    const workflow = new OmpWorkflow();
    const childPrompt = workpoolPrompt("child", "child-b1", ["Verify fixture"]);
    workflow.observe(batchCard("pool-a", "a", "a-b1", ["A"]), 100);
    workflow.observe(batchCard("pool-b", "b", "b-b1", ["B"]), 110);
    workflow.observe(batchCard("child", "child-1", "child-b1", ["Verify fixture"]), 120);
    workflow.observe(lifecycle("a", "started"), 125);
    workflow.observe(lifecycle("b", "started"), 126);
    workflow.observe(
      childEvent("a", {
        type: "tool_execution_start",
        toolCallId: "shared-x",
        toolName: "task",
      }),
      130,
    );
    workflow.observe(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        { assignment: childPrompt, parentToolCallId: "shared-x", sessionFile: "/child-1" },
      ),
      140,
    );
    const linked = coordinatorsOf(workflow);
    expect(linked[2]?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "pool-a",
      nodeId: "a-b1",
    });
    workflow.observe(lifecycle("child-1", "completed"), 150);
    const completed = coordinatorsOf(workflow);
    expect(completed[2]?.coordinator.status).toBe("completed");
    expect(
      workflow.observe(
        childEvent("b", {
          type: "tool_execution_start",
          toolCallId: "shared-x",
          toolName: "task",
        }),
        500,
      ),
    ).toBe(false);
    const afterOwnerReuse = coordinatorsOf(workflow);
    expect(afterOwnerReuse[2]?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "pool-a",
      nodeId: "a-b1",
    });
    expect(afterOwnerReuse[2]?.graph.lastSeq).toBe(completed[2]?.graph.lastSeq);
    expect(afterOwnerReuse[2]?.graph.updatedAt).toBe(completed[2]?.graph.updatedAt);
    workflow.observe(batchCard("child", "child-2", "child-2-b1", ["Second"]), 510);
    const ambiguousPrompt = workpoolPrompt("child", "child-2-b1", ["Second"]);
    workflow.observe(
      progress(
        "child-2",
        { status: "running", task: ambiguousPrompt },
        {
          assignment: ambiguousPrompt,
          parentToolCallId: "shared-x",
          sessionFile: "/child-2",
        },
      ),
      520,
    );
    const ambiguous = coordinatorsOf(workflow)[2]?.graph.nodes.find(
      (node) => node.id === "child-2-b1",
    );
    expect(ambiguous?.upstreamTask).toBeUndefined();
    workflow.observe(lifecycle("child-2", "completed"), 530);
    const beforeEviction = coordinatorsOf(workflow)[2]!.graph;
    for (let index = 0; index < 512; index++) {
      workflow.observe(
        childEvent("b", {
          type: "tool_execution_start",
          toolCallId: `read-${index}`,
          toolName: "read",
        }),
        550 + index,
      );
    }
    workflow.observe(
      childEvent("b", { type: "tool_execution_start", toolCallId: "shared-x", toolName: "task" }),
      1200,
    );
    expect(coordinatorsOf(workflow)[2]!.graph).toEqual(beforeEviction);
  });

  it("does not inherit parent provenance when a worker changes batches or pools without reporting a parent", () => {
    const workflow = new OmpWorkflow();
    const cPrompt = workpoolPrompt("pool-c", "c-b1", ["C"]);
    const dPrompt = workpoolPrompt("pool-d", "d-b1", ["D"]);
    workflow.observe(batchCard("pool-a", "a", "a-b1", ["A"]), 100);
    workflow.observe(batchCard("pool-c", "shared-worker", "c-b1", ["C"]), 110);
    workflow.observe(lifecycle("a", "started"), 115);
    workflow.observe(
      childEvent("a", {
        type: "tool_execution_start",
        toolCallId: "spawn-x",
        toolName: "task",
      }),
      120,
    );
    workflow.observe(
      progress(
        "shared-worker",
        { status: "running", task: cPrompt },
        {
          assignment: cPrompt,
          parentToolCallId: "spawn-x",
          sessionFile: "/shared-worker",
        },
      ),
      130,
    );
    const linked = coordinatorsOf(workflow);
    expect(linked[1]?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "pool-a",
      nodeId: "a-b1",
    });
    workflow.observe(batchCard("pool-d", "shared-worker", "d-b1", ["D"]), 140);
    workflow.observe(
      progress(
        "shared-worker",
        { status: "running", task: dPrompt },
        { assignment: dPrompt, sessionFile: "/shared-worker" },
      ),
      150,
    );
    const moved = coordinatorsOf(workflow);
    expect(moved[2]?.graph.nodes.map((node) => node.id)).toEqual(["d-b1"]);
    expect(moved[2]?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    workflow.observe(batchCard("pool-d", "shared-worker", "d-b2", ["D again"]), 160);
    const samePoolReuse = coordinatorsOf(workflow)[2]?.graph.nodes.find(
      (node) => node.id === "d-b2",
    );
    expect(samePoolReuse?.upstreamTask).toBeUndefined();
  });

  it("binds successive assignments to their own parents and restores terminal roster entries", () => {
    const workflow = new OmpWorkflow();
    for (const id of ["A", "B"]) {
      workflow.observe(batchCard(id, id, id, ["Delegate"]), 100);
      workflow.observe(
        childEvent(id, {
          type: "tool_execution_start",
          toolCallId: `call-${id}`,
          toolName: "task",
        }),
        110,
      );
    }
    for (const [pool, parent] of [
      ["C", "A"],
      ["D", "B"],
    ] as const) {
      workflow.observe(
        progress(
          "worker",
          { status: "running" },
          {
            assignment: workpoolPrompt(pool, pool, ["Review"]),
            parentToolCallId: `call-${parent}`,
          },
        ),
        120,
      );
    }
    workflow.observeRoster([
      {
        id: "finished",
        status: "completed",
        lastUpdate: 130,
        assignment: workpoolPrompt("E", "E", ["Audit"]),
        parentToolCallId: "call-A",
      },
    ]);
    expect(
      coordinatorsOf(workflow)
        .slice(2)
        .map(({ graph }) => graph.nodes[0]?.upstreamTask),
    ).toEqual([
      { runId: "A", nodeId: "A" },
      { runId: "B", nodeId: "B" },
      { runId: "A", nodeId: "A" },
    ]);
  });

  it.each([true, false])(
    "prefers the roster assignment over a pending parent after IRC (previous turn ended: %s)",
    (ended) => {
      const workflow = new OmpWorkflow();
      for (const id of ["A", "B"]) {
        workflow.observe(batchCard(id, id, id, ["Delegate"]), 100);
        workflow.observe(
          childEvent(id, {
            type: "tool_execution_start",
            toolCallId: `call-${id}`,
            toolName: "task",
          }),
          110,
        );
      }
      workflow.observe(lifecycle("worker", "started", { parentToolCallId: "call-A" }), 120);
      if (ended) workflow.observe(lifecycle("worker", "completed"), 130);
      workflow.observe(batchCard("D", "worker", "D", ["Review"]), 140);
      const child = () => coordinatorsOf(workflow)[2]?.graph.nodes[0];
      if (ended) expect(child()?.upstreamTask).toBeUndefined();
      else expect(child()?.upstreamTask?.runId).toBe("A");
      workflow.observeRoster([
        {
          id: "worker",
          status: "completed",
          lastUpdate: 150,
          assignment: workpoolPrompt("D", "D", ["Review"]),
          parentToolCallId: "call-B",
        },
      ]);
      expect(child()?.upstreamTask).toEqual({ runId: "B", nodeId: "B" });
      expect(child()?.state).toBe("completed");
    },
  );

  it("preserves verified same-pool parent edges and waves through tool call owner eviction", () => {
    const workflow = new OmpWorkflow();
    const childPrompt = workpoolPrompt("work", "child-1-b1", ["Verify fixture"]);
    workflow.observe(batchCard("work", "root-1", "root-1-b1", ["Coordinate"]), 100);
    workflow.observe(batchCard("work", "child-1", "child-1-b1", ["Verify fixture"]), 110);
    workflow.observe(lifecycle("root-1", "started"), 115);
    workflow.observe(
      childEvent("root-1", {
        type: "tool_execution_start",
        toolCallId: "task-tool",
        toolName: "task",
      }),
      120,
    );
    workflow.observe(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        {
          assignment: childPrompt,
          parentToolCallId: "task-tool",
          sessionFile: "/child-1",
        },
      ),
      130,
    );
    const before = onlyCoordinator(workflow).graph;
    expect(before.edges).toEqual([{ from: "root-1-b1", to: "child-1-b1" }]);
    expect(before.waves).toEqual([
      { index: 0, nodeIds: ["root-1-b1"] },
      { index: 1, nodeIds: ["child-1-b1"] },
    ]);
    for (let index = 0; index < 512; index++) {
      workflow.observe(
        childEvent("root-1", {
          type: "tool_execution_start",
          toolCallId: `read-${index}`,
          toolName: "read",
        }),
        140 + index,
      );
    }
    const after = onlyCoordinator(workflow).graph;
    expect(after.edges).toEqual([{ from: "root-1-b1", to: "child-1-b1" }]);
    expect(after.waves).toEqual([
      { index: 0, nodeIds: ["root-1-b1"] },
      { index: 1, nodeIds: ["child-1-b1"] },
    ]);
  });

  it("omits cross-pool upstreamTask when the owner node falls outside the truncated owner graph", () => {
    const workflow = new OmpWorkflow();
    const childPrompt = workpoolPrompt("child", "child-b1", ["Verify fixture"]);
    workflow.observe(batchCard("parent", "parent-1", "parent-b1", ["Coordinate"]), 100);
    workflow.observe(batchCard("child", "child-1", "child-b1", ["Verify fixture"]), 110);
    workflow.observe(lifecycle("parent-1", "started"), 115);
    workflow.observe(
      childEvent("parent-1", {
        type: "tool_execution_start",
        toolCallId: "truncated-tool",
        toolName: "task",
      }),
      120,
    );
    workflow.observe(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        { assignment: childPrompt, parentToolCallId: "truncated-tool", sessionFile: "/child-1" },
      ),
      130,
    );
    const linked = coordinatorsOf(workflow);
    expect(linked[1]?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "parent",
      nodeId: "parent-b1",
    });
    const linkedSeq = linked[1]?.graph.lastSeq;
    for (let index = 0; index < 96; index++) {
      workflow.observe(
        batchCard("parent", `bulk-${index}`, `bulk-${index}`, ["Bulk"]),
        200 + index,
      );
    }
    const entries = coordinatorsOf(workflow);
    expect(entries[0]?.graph.nodes).toHaveLength(96);
    expect(entries[0]?.graph.nodes.map((node) => node.id)).not.toContain("parent-b1");
    expect(entries[0]?.graph.truncated).toBe(true);
    expect(encodeJson(entries[0]?.coordinator.messages)).toContain("[truncated]");
    const child = entries.find((entry) => entry.coordinator.taskRef === "child");
    expect(child?.graph.nodes[0]?.id).toBe("child-b1");
    expect(child?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    expect(child?.graph.lastSeq).toBe((linkedSeq ?? 0) + 1);
    expect(child?.graph.truncated).toBe(true);
    expect(encodeJson(child?.coordinator.messages)).toContain("[truncated]");
  });

  it("emits observable child revision updates for late parent ownership without extending completed groups", () => {
    const workflow = new OmpWorkflow();
    const childPrompt = workpoolPrompt("child", "child-b1", ["Verify fixture"]);
    workflow.observe(batchCard("parent", "parent-1", "parent-b1", ["Coordinate"]), 100);
    workflow.observe(batchCard("child", "child-1", "child-b1", ["Verify fixture"]), 110);
    workflow.observe(lifecycle("parent-1", "started"), 115);
    workflow.observe(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        { assignment: childPrompt, parentToolCallId: "late-tool", sessionFile: "/child-1" },
      ),
      130,
    );
    workflow.observe(lifecycle("child-1", "completed"), 150);
    const before = coordinatorsOf(workflow);
    const beforeChild = before[1];
    expect(beforeChild?.graph.nodes[0]?.upstreamTask).toBeUndefined();
    expect(beforeChild?.graph.updatedAt).toBe(150);
    expect(beforeChild?.coordinator.completedAt).toBeDefined();
    const beforeSeq = beforeChild?.graph.lastSeq ?? 0;
    expect(
      workflow.observe(
        childEvent("parent-1", {
          type: "tool_execution_start",
          toolCallId: "late-tool",
          toolName: "task",
        }),
        500,
      ),
    ).toBe(true);
    const after = coordinatorsOf(workflow);
    const afterChild = after[1];
    expect(afterChild?.graph.lastSeq).toBe(beforeSeq + 1);
    expect(afterChild?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "parent",
      nodeId: "parent-b1",
    });
    expect(afterChild?.graph.updatedAt).toBe(150);
    expect(afterChild?.coordinator.completedAt).toBe(beforeChild?.coordinator.completedAt);
    expect(
      workflow.observe(
        childEvent("parent-1", {
          type: "tool_execution_start",
          toolCallId: "unrelated-tool",
          toolName: "task",
        }),
        600,
      ),
    ).toBe(false);
    const afterUnrelated = coordinatorsOf(workflow);
    expect(afterUnrelated[1]?.graph.lastSeq).toBe(beforeSeq + 1);
    expect(afterUnrelated[1]?.graph.updatedAt).toBe(150);
  });

  it("keeps child revision stable when owner truncation drops an unrelated node", () => {
    const workflow = new OmpWorkflow();
    const childPrompt = workpoolPrompt("child", "child-b1", ["Verify fixture"]);
    workflow.observe(batchCard("parent", "old-1", "old-b1", ["Old"]), 100);
    workflow.observe(batchCard("parent", "parent-1", "parent-b1", ["Coordinate"]), 110);
    workflow.observe(batchCard("child", "child-1", "child-b1", ["Verify fixture"]), 120);
    workflow.observe(lifecycle("parent-1", "started"), 125);
    workflow.observe(
      childEvent("parent-1", {
        type: "tool_execution_start",
        toolCallId: "kept-tool",
        toolName: "task",
      }),
      130,
    );
    workflow.observe(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        { assignment: childPrompt, parentToolCallId: "kept-tool", sessionFile: "/child-1" },
      ),
      140,
    );
    const before = coordinatorsOf(workflow);
    const childBefore = before[1];
    expect(childBefore?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "parent",
      nodeId: "parent-b1",
    });
    for (let index = 0; index < 95; index++) {
      workflow.observe(
        batchCard("parent", `bulk-${index}`, `bulk-${index}`, ["Bulk"]),
        200 + index,
      );
    }
    const entries = coordinatorsOf(workflow);
    expect(entries[0]?.graph.nodes).toHaveLength(96);
    expect(entries[0]?.graph.nodes.map((node) => node.id)).toContain("parent-b1");
    expect(entries[0]?.graph.nodes.map((node) => node.id)).not.toContain("old-b1");
    const childAfter = entries[1];
    expect(childAfter?.graph.nodes[0]?.upstreamTask).toEqual({
      runId: "parent",
      nodeId: "parent-b1",
    });
    expect(childAfter?.graph.lastSeq).toBe(childBefore?.graph.lastSeq);
    expect(childAfter?.graph.updatedAt).toBe(childBefore?.graph.updatedAt);
  });

  it("replays cross-pool history after reset with verified upstreamTask only in the bound session", () => {
    const recorded: Array<{ readonly event: PiRpcRecord; readonly at: number }> = [];
    const record = (event: PiRpcRecord, at: number) => recorded.push({ event, at });
    const childPrompt = workpoolPrompt("child", "child-b1", ["Verify fixture"]);
    record(batchCard("parent", "parent-1", "parent-b1", ["Coordinate"]), 100);
    record(batchCard("child", "child-1", "child-b1", ["Verify fixture"]), 110);
    record(lifecycle("parent-1", "started"), 115);
    record(
      childEvent("parent-1", {
        type: "tool_execution_start",
        toolCallId: "replay-tool",
        toolName: "task",
      }),
      120,
    );
    record(
      progress(
        "child-1",
        { status: "running", task: childPrompt },
        { assignment: childPrompt, parentToolCallId: "replay-tool", sessionFile: "/child-1" },
      ),
      130,
    );
    const workflow = new OmpWorkflow();
    const replay = () => {
      for (const entry of recorded) workflow.observe(entry.event, entry.at);
      const entries = coordinatorsOf(workflow);
      expect(entries[1]?.graph.nodes[0]?.upstreamTask).toEqual({
        runId: "parent",
        nodeId: "parent-b1",
      });
      expect(workflow.snapshotResults("/other")).toEqual([]);
    };
    replay();
    workflow.reset();
    replay();
  });

  it("tracks failures, item errors, retries and redacts secrets across graph fields", () => {
    const workflow = new OmpWorkflow();
    const assignment = workpoolPrompt("secure", "secure-1-b1", [
      "Inspect token=assignment-secret and sk-live1234567890",
    ]);
    workflow.observe(
      batchCard("secure", "secure-1", "secure-1-b1", [
        "Inspect token=assignment-secret and sk-live1234567890",
      ]),
      100,
    );
    workflow.observe(lifecycle("secure-1", "started"), 110);
    workflow.observe(
      progress(
        "secure-1",
        {
          stage: "Checking token=stage-secret",
          resolvedModelIdentity: "router/reviewer",
          retryState: {
            attempt: 1,
            maxAttempts: 3,
            delayMs: 100,
            errorMessage: "rate limit token=retry-secret",
          },
        },
        { assignment, task: assignment, sessionFile: "/secure-1" },
      ),
      200,
    );
    const retried = onlyCoordinator(workflow).graph;
    expect(retried.nodes[0]).toMatchObject({
      id: "secure-1-b1",
      taskId: "secure-1",
      state: "running",
      attempt: 2,
      progress: "Checking token=[redacted]",
      lastError: { code: "auto_retry", message: "rate limit token=[redacted]" },
    });
    expect(
      workflow.observe(
        childEvent("secure-1", { type: "auto_retry_end", success: true, attempt: 1 }),
        210,
      ),
    ).toBe(true);
    const recovered = onlyCoordinator(workflow).graph;
    expect(recovered.nodes[0]).toMatchObject({ attempt: 2, state: "running" });
    expect(recovered.nodes[0]?.lastError).toBeUndefined();
    expect(
      workflow.observe(
        childEvent("secure-1", {
          type: "auto_retry_start",
          attempt: 2,
          maxAttempts: 3,
          delayMs: 200,
          errorMessage: "still rate limited token=retry-secret-2",
        }),
        220,
      ),
    ).toBe(true);
    expect(
      workflow.observe(
        childEvent("secure-1", { type: "auto_retry_end", success: true, attempt: 2 }),
        222,
      ),
    ).toBe(true);
    expect(
      workflow.observe(
        childEvent("secure-1", {
          type: "message_end",
          message: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "yield-1",
                name: "yield",
                arguments: { key: 1, error: "item failed token=item-secret" },
              },
            ],
          },
        }),
        225,
      ),
    ).toBe(true);
    expect(
      workflow.observe(
        childEvent("secure-1", {
          type: "message_end",
          message: {
            role: "toolResult",
            toolCallId: "yield-1",
            toolName: "yield",
            details: { status: "success", error: "item failed token=item-secret" },
            content: "Item 1 submitted. All workpool items are complete; ending this turn.",
          },
        }),
        230,
      ),
    ).toBe(false);
    expect(workflow.observe(lifecycle("secure-1", "completed"), 250)).toBe(true);
    const failed = onlyCoordinator(workflow);
    expect(failed.graph.status).toBe("failed");
    expect(failed.graph.nodes[0]).toMatchObject({
      id: "secure-1-b1",
      state: "failed",
      attempt: 3,
      completedAt: 250,
    });
    expect(failed.graph.nodes[0]?.lastError?.message).toBe("item failed token=[redacted]");
    const serialized = encodeJson(workflow.snapshotResults("/parent"));
    for (const secret of [
      "assignment-secret",
      "stage-secret",
      "retry-secret",
      "item-secret",
      "sk-live1234567890",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain("[redacted]");
  });

  it("reads failed batch turn results and job completions without losing the native error", () => {
    const workflow = new OmpWorkflow();
    workflow.observe(batchCard("review", "review-1", "review-1-b1", ["Review fixture"]), 100);
    workflow.observe(lifecycle("review-1", "started"), 110);
    workflow.observe(
      asyncResult(
        [
          "Pool `review` · agent `review-1` · batch `review-1-b1` failed (1 item(s)):",
          "- [review#1] failed — Review fixture",
          "provider rejected token=job-secret",
          "Transcript: history://review-1 · full output: agent://review-1",
        ].join("\n"),
        [{ jobId: "review-1-b1", type: "task", status: "failed", agentId: "review-1" }],
      ),
      200,
    );
    const failed = onlyCoordinator(workflow);
    expect(failed.graph.status).toBe("failed");
    expect(failed.graph.nodes[0]).toMatchObject({
      id: "review-1-b1",
      taskId: "review-1",
      state: "failed",
      completedAt: 200,
      lastError: { code: "batch_failed", message: "provider rejected token=[redacted]" },
    });
    expect(failed.coordinator).toMatchObject({
      status: "failed",
      finished: true,
      stopReason: "error",
    });
  });

  it("resets graph state, keeps per-pool sequence and time monotonic, and isolates bound sessions", () => {
    const workflow = new OmpWorkflow();
    workflow.observe(batchCard("review", "review-1", "review-1-b1", ["First item"]), 1000);
    const first = onlyCoordinator(workflow, "/parent");
    expect(first.graph.nodes).toHaveLength(1);
    expect(workflow.snapshotResults("/other")).toEqual([]);
    workflow.reset();
    expect(workflow.snapshotResults("/parent")).toEqual([]);
    workflow.observe(batchCard("review", "review-2", "review-2-b1", ["Second item"]), 900);
    const second = onlyCoordinator(workflow, "/parent");
    expect(second.graph.nodes.map((node) => node.id)).toEqual(["review-2-b1"]);
    expect(second.graph.lastSeq).toBeGreaterThan(first.graph.lastSeq);
    expect(second.graph.updatedAt).toBeGreaterThanOrEqual(first.graph.updatedAt);
    expect(second.graph.createdAt).toBeGreaterThanOrEqual(first.graph.updatedAt);
    expect(workflow.snapshotResults("/other")).toEqual([]);
  });
});
