import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId } from "@t3tools/contracts";
import { handoffSourceModelSelections } from "./Orchestrator.ts";

const run = (instanceId: string, model: string) => ({
  modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model },
});

describe("handoffSourceModelSelections", () => {
  it("keeps each source model once, ending with the model used right before the switch", () => {
    expect(
      handoffSourceModelSelections([
        run("codex", "gpt-5.4"),
        run("codex", "gpt-5.4-mini"),
        run("codex", "gpt-5.4"),
        run("claudeAgent", "claude-sonnet-4-6"),
      ]).map((selection) => selection.model),
    ).toEqual(["gpt-5.4-mini", "gpt-5.4", "claude-sonnet-4-6"]);
  });
});
