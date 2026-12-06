import { describe, expect, it } from "vite-plus/test";
import { prefillOmoWorkflowPrompt } from "./omo-workflow-prompt";

describe("prefillOmoWorkflowPrompt", () => {
  it("prefills a blank draft without sending", () => {
    expect(prefillOmoWorkflowPrompt("")).toBe("mass ulw ");
  });

  it("preserves the entire existing draft and is idempotent", () => {
    const draft = "Fix the build\n\nThen update docs.  ";
    const result = prefillOmoWorkflowPrompt(draft);
    expect(result).toBe(`mass ulw ${draft}`);
    expect(prefillOmoWorkflowPrompt(result)).toBe(result);
  });

  it("does not mistake a longer keyword for the workflow trigger", () => {
    expect(prefillOmoWorkflowPrompt("mass ulworkflow")).toBe("mass ulw mass ulworkflow");
  });
});
