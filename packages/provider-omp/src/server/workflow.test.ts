import { OrchestrationV2SubagentWorkflow, OrchestrationV2WorkflowGraph } from "@t3tools/contracts";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { ompRecord } from "./framing.ts";
import { OmpWorkflow, parseOmpWorkpoolPrompt } from "./workflow.ts";

const decodeGraph = Schema.decodeUnknownSync(OrchestrationV2WorkflowGraph);
const decodeWorkflow = Schema.decodeUnknownSync(OrchestrationV2SubagentWorkflow);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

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
    expect(graph.waves).toEqual([
      { index: 0, nodeIds: ["root-1-b1"] },
      { index: 1, nodeIds: ["child-1-b1"] },
    ]);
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
