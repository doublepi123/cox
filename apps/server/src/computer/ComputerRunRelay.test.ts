import { describe, expect, it } from "vite-plus/test";
import { OrchestrationV2RunStatus, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import { computerThreadEvent, runStatusComputerState } from "./ComputerRunRelay.ts";

describe("computer run relay", () => {
  it.each([
    ["completed", "completed"],
    ["failed", "failed"],
    ["interrupted", "stopped"],
    ["cancelled", "stopped"],
    ["rolled_back", "stopped"],
    ["running", undefined],
    ["waiting", undefined],
  ] as const)("maps run status %s to %s", (status, state) => {
    expect(runStatusComputerState(status)).toBe(state);
  });

  it("maps every run status", () => {
    for (const status of OrchestrationV2RunStatus.literals) runStatusComputerState(status);
  });

  it.each([
    ["user_input_request", "waiting", null, "waiting-user"],
    ["approval_request", "waiting", null, "waiting-user"],
    ["user_input_request", "completed", null, "waiting-model"],
    ["user_input_request", "waiting", "nested", undefined],
    ["tool_call", "waiting", null, undefined],
  ] as const)("shows pending user work for %s %s %s", (type, status, parentItemId, state) => {
    const event = { type: "turn-item.updated", payload: { type, status, parentItemId } };
    expect(computerThreadEvent(event as OrchestrationV2DomainEvent)).toBe(state);
  });
});
