import { describe, expect, it } from "vite-plus/test";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { toggleOmpWorkflow } from "./workflow-prompt";

const draft = "Fix the build\n\nThen update docs.  ";

describe("provider workflow delivery", () => {
  it("sends both OMP keywords exactly once regardless of selection order", () => {
    const nativeWorkflow = toggleOmpWorkflow("omp-workflowz", "omp-orchestrate");
    expect(nativeWorkflow).toBe(toggleOmpWorkflow("omp-orchestrate", "omp-workflowz"));
    const input = { driver: "omp", nativeWorkflow, records: [], text: draft };
    const sent = projectComposerContextForProvider(input);
    expect(sent).toBe(`orchestrate workflowz ${draft}`);
    expect(input.text).toBe(draft);
    expect(projectComposerContextForProvider({ ...input, text: sent })).toBe(sent);
    expect(projectComposerContextForProvider({ ...input, driver: "omo" })).toBe(draft);
    expect(projectComposerContextForProvider({ ...input, text: "/compact" })).toBe("/compact");
  });

  it("does not turn code, filenames or uppercase words into an already selected OMP trigger", () => {
    for (const text of ["orchestrate.ts", "orchestrate-test", "ORCHESTRATE", "`orchestrate`"]) {
      expect(
        projectComposerContextForProvider({
          driver: "omp",
          nativeWorkflow: "omp-orchestrate",
          text,
          records: [],
        }),
      ).toBe(`orchestrate ${text}`);
    }
  });

  it("adds only the standalone ULW trigger for OMO and respects typed commands", () => {
    const input = { driver: "omo", nativeWorkflow: "omo-ulw" as const, records: [], text: draft };
    expect(projectComposerContextForProvider(input)).toBe(`ulw ${draft}`);
    expect(projectComposerContextForProvider({ ...input, driver: "omp" })).toBe(draft);
    for (const text of ["  ULW work", "ulw", "mass ulw work", " /compact"]) {
      expect(projectComposerContextForProvider({ ...input, text })).toBe(text);
    }
    expect(projectComposerContextForProvider({ ...input, text: "ulw.ts" })).toBe("ulw ulw.ts");
  });

  it("keeps the OMO keyword out of other providers, without duplicating typed triggers", () => {
    const input = {
      driver: "omo",
      nativeWorkflow: "omo-parallel" as const,
      text: draft,
      records: [],
    };
    expect(projectComposerContextForProvider(input)).toBe(`mass ulw ${draft}`);
    expect(projectComposerContextForProvider({ ...input, driver: "omp" })).toBe(draft);
    expect(projectComposerContextForProvider({ ...input, text: "  MASS ULW work" })).toBe(
      "  MASS ULW work",
    );
    expect(projectComposerContextForProvider({ ...input, text: "mass ulworkflow" })).toBe(
      "mass ulw mass ulworkflow",
    );
  });
});
