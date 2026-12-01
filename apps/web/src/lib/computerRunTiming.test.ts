import { NodeId, ProviderTurnId, RunAttemptId, RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { computerRunTiming } from "./computerRunTiming";

const at = (epochMs: number) => DateTime.makeUnsafe(epochMs);
const id = RunId.make("computer");
const otherId = RunId.make("unrelated");
const rootNodeId = NodeId.make("root");
const turnId = ProviderTurnId.make("turn");
const attemptId = RunAttemptId.make("attempt");
const start = {
  thread: { lineage: {} },
  runs: [
    { id, ordinal: 1, requestedAt: at(0), completedAt: at(1200), rootNodeId },
    { id: otherId, ordinal: 2, requestedAt: at(1500), completedAt: at(2000), rootNodeId: null },
  ],
  attempts: [{ id: attemptId, runId: id }],
  nodes: [{ id: rootNodeId, runId: id }],
  providerTurns: [{ id: turnId, runAttemptId: attemptId, nodeId: rootNodeId, startedAt: at(10) }],
  turnItems: [
    {
      type: "dynamic_tool",
      runId: id,
      toolName: "mcp__cox__computer_click",
      startedAt: at(300),
      completedAt: at(600),
    },
    {
      type: "dynamic_tool",
      runId: id,
      toolName: "cox.computer_element",
      startedAt: at(500),
      completedAt: at(690),
    },
    {
      type: "dynamic_tool",
      runId: otherId,
      toolName: "mcp__others__computer_screenshot",
      startedAt: at(1500),
      completedAt: at(1900),
    },
  ],
  runtimeRequests: [
    {
      providerTurnId: turnId,
      nodeId: rootNodeId,
      kind: "permission" as const,
      createdAt: at(310),
      resolvedAt: at(500),
    },
    {
      providerTurnId: null,
      nodeId: rootNodeId,
      kind: "user_input" as const,
      createdAt: at(450),
      resolvedAt: at(520),
    },
    {
      providerTurnId: null,
      nodeId: rootNodeId,
      kind: "auth_refresh" as const,
      createdAt: at(10),
      resolvedAt: at(1000),
    },
  ],
};

it("reports selected computer run and joins overlapping spans without inventing model timings", () => {
  expect(computerRunTiming(start)).toEqual({
    runOrdinal: 1,
    elapsedMs: 1200,
    observedToolCalls: 2,
    toolWallMs: 390,
    observedUserWaitMs: 210,
    measuredProviderTurns: 0,
    providerTurns: 1,
  });
});

it("uses actual provider timings and leaves unavailable request timings absent", () => {
  expect(
    computerRunTiming({
      ...start,
      providerTurns: [
        {
          ...start.providerTurns[0]!,
          modelTiming: {
            source: "omo_provider_hooks",
            observedModelRoundtrips: 3,
            firstTokenMs: 73,
          },
        },
        { ...start.providerTurns[0]!, id: ProviderTurnId.make("later"), startedAt: at(730) },
      ],
    }),
  ).toMatchObject({
    observedModelRoundtrips: 3,
    firstTokenMs: 73,
    measuredProviderTurns: 1,
    providerTurns: 2,
  });
});
