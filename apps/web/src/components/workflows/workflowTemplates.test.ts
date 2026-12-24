import { describe, expect, it } from "vite-plus/test";

import {
  WORKFLOW_DSL_GUIDE,
  WORKFLOW_TEMPLATE_PROJECT_REQUIRED,
  WORKFLOW_TEMPLATES,
  buildWorkflowDraftingPrompt,
  extractWorkflowProposal,
  inferTriggerChoice,
  isWorkflowFileName,
  renderWorkflowTemplate,
  suggestedWorkflowFileName,
  workflowNameFromSource,
  workflowNamesFromSource,
} from "./workflowTemplates";

const project = "/home/me/app";

interface SchemaMarker {
  readonly kind: string;
  readonly [key: string]: unknown;
}

interface FixtureEffect {
  [Symbol.iterator](): Generator<() => unknown, unknown, unknown>;
}

const fixtureEffect = (run: () => unknown): FixtureEffect => ({
  *[Symbol.iterator](): Generator<() => unknown, unknown, unknown> {
    return yield run;
  },
});

class StopSignal extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

const schemaFixtures = {
  String: { kind: "string" } as SchemaMarker,
  Number: { kind: "number" } as SchemaMarker,
  Boolean: { kind: "boolean" } as SchemaMarker,
  Struct: (fields: Record<string, SchemaMarker>): SchemaMarker => ({ kind: "struct", fields }),
  Array: (item: SchemaMarker): SchemaMarker => ({ kind: "array", item }),
  Literals: (values: ReadonlyArray<string>): SchemaMarker => ({ kind: "literals", values }),
};

const optionFixtures = {
  none: { _tag: "None" as const },
  some: (value: unknown) => ({ _tag: "Some" as const, value }),
  isNone: (value: { readonly _tag?: string } | null | undefined) => value?._tag === "None",
};

interface FixtureAgentCall {
  readonly name: string;
  readonly options: Record<string, unknown>;
}

interface FixtureAskCall {
  readonly name: string;
  readonly options: Record<string, unknown>;
}

interface FixtureEffectCall {
  readonly kind: string;
  readonly args: ReadonlyArray<unknown>;
}

interface FixtureOutcome {
  readonly kind: "returned";
  readonly value: unknown;
}

interface FixtureStop {
  readonly kind: "stopped";
  readonly reason: string;
}

interface TemplateRunInput {
  readonly payload: unknown;
  readonly agent?: (
    name: string,
    options: Record<string, unknown>,
  ) => { readonly value: unknown; readonly thread?: unknown } | undefined;
  readonly ask?: (name: string, options: Record<string, unknown>) => unknown;
}

interface TemplateDefinition {
  readonly name: string;
  readonly options: Record<string, unknown>;
  readonly body: (payload: unknown) => Generator<() => unknown, unknown, unknown>;
}

function executeTemplate(source: string, input: TemplateRunInput) {
  let definition: TemplateDefinition | undefined;
  const agents: Array<FixtureAgentCall> = [];
  const asks: Array<FixtureAskCall> = [];
  const effects: Array<FixtureEffectCall> = [];
  const cox = {
    workflow: (
      name: string,
      options: Record<string, unknown>,
      body: TemplateDefinition["body"],
    ) => {
      definition = { name, options, body };
      return definition;
    },
    agent: (name: string, options: Record<string, unknown>) =>
      fixtureEffect(() => {
        agents.push({ name, options });
        const result = input.agent?.(name, options);
        if (result === undefined) throw new Error(`No fixture answer for agent ${name}.`);
        return result;
      }),
    ask: (name: string, options: Record<string, unknown>) =>
      fixtureEffect(() => {
        asks.push({ name, options });
        return input.ask?.(name, options) ?? optionFixtures.none;
      }),
    stop: (reason: string) =>
      fixtureEffect(() => {
        throw new StopSignal(reason);
      }),
    log: (name: string, message: string) =>
      fixtureEffect(() => {
        effects.push({ kind: "log", args: [name, message] });
      }),
    title: (text: string) =>
      fixtureEffect(() => {
        effects.push({ kind: "title", args: [text] });
      }),
    subject: (value: unknown) =>
      fixtureEffect(() => {
        effects.push({ kind: "subject", args: [value] });
      }),
    tags: (values: ReadonlyArray<string>) =>
      fixtureEffect(() => {
        effects.push({ kind: "tags", args: [values] });
      }),
    PullRequest: { kind: "PullRequest" },
    Tick: { kind: "Tick" },
    daily: (time: string, options: Record<string, unknown>) => ({ kind: "daily", time, options }),
    every: (duration: string) => ({ kind: "every", duration }),
    pullRequests: {
      opened: (options: Record<string, unknown>) => ({ kind: "pullRequestOpened", options }),
    },
    webhook: (name: string) => ({ kind: "webhook", name }),
  };
  const effectFixtures = {
    fn: (body: TemplateDefinition["body"]) => body,
  };
  const runSource = new Function("Cox", "Effect", "Schema", "Option", source);
  runSource(cox, effectFixtures, schemaFixtures, optionFixtures);
  if (definition === undefined) throw new Error("The template defined no workflow.");
  const generator = definition.body(input.payload);
  let step = generator.next();
  let outcome: FixtureOutcome | FixtureStop;
  while (true) {
    if (step.done) {
      outcome = { kind: "returned", value: step.value };
      break;
    }
    const thunk = step.value;
    try {
      if (typeof thunk !== "function") throw new Error("The template yielded a non-effect.");
      step = generator.next(thunk());
    } catch (error) {
      if (error instanceof StopSignal) {
        outcome = { kind: "stopped", reason: error.reason };
        break;
      }
      throw error;
    }
  }
  return { definition, agents, asks, effects, outcome };
}

const runTemplate = (id: (typeof WORKFLOW_TEMPLATES)[number]["id"], input: TemplateRunInput) => {
  const template = WORKFLOW_TEMPLATES.find((candidate) => candidate.id === id);
  if (template === undefined) throw new Error(`Missing template ${id}.`);
  return executeTemplate(renderWorkflowTemplate(template, { project }), input);
};

describe("workflow templates", () => {
  it("ships the three authoring templates with safe file names", () => {
    expect(WORKFLOW_TEMPLATES.map((template) => template.id)).toEqual([
      "pr-triage",
      "schedule-report",
      "manual-review",
    ]);
    expect(WORKFLOW_TEMPLATES.map((template) => template.fileName)).toEqual([
      "pr-triage.ts",
      "scheduled-report.ts",
      "manual-review.ts",
    ]);
    for (const template of WORKFLOW_TEMPLATES) {
      expect(isWorkflowFileName(template.fileName)).toBe(true);
    }
  });

  it("requires a registered project before rendering or running any template", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      expect(() => renderWorkflowTemplate(template)).toThrow(WORKFLOW_TEMPLATE_PROJECT_REQUIRED);
      expect(() => renderWorkflowTemplate(template, { project: "   " })).toThrow(
        WORKFLOW_TEMPLATE_PROJECT_REQUIRED,
      );
    }
  });

  it("runs PR triage with a structured review and project settings", () => {
    const pullRequest = {
      number: 42,
      title: "Fix login",
      repository: "Me/App",
      url: "https://github.com/Me/App/pull/42",
    };
    const run = runTemplate("pr-triage", {
      payload: pullRequest,
      agent: () => ({
        value: { summary: "Touched login", risk: "high", focus: ["src/login.ts"] },
        thread: { threadId: "triage-thread" },
      }),
    });

    expect(run.definition.name).toBe("pr-triage");
    expect(run.definition.options.version).toBe(1);
    expect(run.definition.options.phases).toEqual(["Triage"]);
    expect(run.definition.options.stepPhases).toEqual({ triage: "Triage" });
    expect(run.definition.options.payload).toEqual({ kind: "PullRequest" });
    expect(run.definition.options.triggers).toEqual([
      { kind: "pullRequestOpened", options: { project } },
    ]);
    expect(run.agents).toHaveLength(1);
    const triage = run.agents[0]!;
    expect(triage.name).toBe("triage");
    expect(triage.options.project).toBe(project);
    expect(triage.options.thread).toBeUndefined();
    expect(triage.options.returns).toEqual({
      kind: "struct",
      fields: {
        summary: { kind: "string" },
        risk: { kind: "literals", values: ["low", "medium", "high"] },
        focus: { kind: "array", item: { kind: "string" } },
      },
    });
    expect(run.effects).toContainEqual({ kind: "title", args: ["Triage #42 Fix login"] });
    expect(run.effects).toContainEqual({
      kind: "subject",
      args: [pullRequest],
    });
    expect(run.effects).toContainEqual({ kind: "tags", args: [["pr-triage"]] });
    expect(run.effects).toContainEqual({
      kind: "log",
      args: ["start", "Reviewing Me/App#42"],
    });
    expect(run.outcome).toEqual({ kind: "returned", value: "high: Touched login" });
  });

  it("hands the gathered thread to the scheduled report continuation without new-thread options", () => {
    const gatherThread = { threadId: "gather-thread" };
    const run = runTemplate("schedule-report", {
      payload: { scheduledAt: "2026-12-24T09:00:00.000Z" },
      agent: (name) => {
        if (name === "gather") {
          return {
            value: { highlights: ["Shipped login"], risks: ["None"], followUps: ["Docs"] },
            thread: gatherThread,
          };
        }
        if (name === "report") {
          return { value: "Weekly report", thread: gatherThread };
        }
        throw new Error(`Unexpected agent ${name}.`);
      },
    });

    expect(run.definition.name).toBe("scheduled-report");
    expect(run.definition.options.payload).toEqual({ kind: "Tick" });
    expect(run.definition.options.triggers).toEqual([
      { kind: "daily", time: "09:00", options: { weekdays: [1, 2, 3, 4, 5] } },
    ]);
    expect(run.definition.options.phases).toEqual(["Gather", "Report"]);
    expect(run.definition.options.stepPhases).toEqual({ gather: "Gather", report: "Report" });
    expect(run.agents.map((call) => call.name)).toEqual(["gather", "report"]);
    const gather = run.agents[0]!;
    const report = run.agents[1]!;
    expect(gather.options.project).toBe(project);
    expect(gather.options.thread).toBeUndefined();
    expect(gather.options.returns).toEqual({
      kind: "struct",
      fields: {
        highlights: { kind: "array", item: { kind: "string" } },
        risks: { kind: "array", item: { kind: "string" } },
        followUps: { kind: "array", item: { kind: "string" } },
      },
    });
    expect(report.options.thread).toBe(gatherThread);
    for (const key of [
      "project",
      "environment",
      "model",
      "title",
      "workspace",
      "runtimeMode",
      "interactionMode",
    ]) {
      expect(report.options[key]).toBeUndefined();
    }
    expect(report.options.returns).toEqual({ kind: "string" });
    expect(run.outcome).toEqual({ kind: "returned", value: "Weekly report" });
  });

  it("asks for structured review in manual review and stops when a person does not publish", () => {
    const draft = "Draft response";
    const answers = [
      { kind: "none" as const },
      { kind: "some" as const, value: { choice: "Revise", reason: "Add detail" } },
      { kind: "some" as const, value: { choice: "Publish" } },
    ];
    for (const answer of answers) {
      const run = runTemplate("manual-review", {
        payload: { change: "Update onboarding docs" },
        agent: () => ({ value: draft, thread: { threadId: "draft-thread" } }),
        ask: () =>
          answer.kind === "none" ? optionFixtures.none : optionFixtures.some(answer.value),
      });

      expect(run.definition.name).toBe("manual-review");
      expect(run.definition.options.asks).toEqual({ review: "Ready to publish?" });
      expect(run.definition.options.phases).toEqual(["Draft", "Review"]);
      expect(run.definition.options.stepPhases).toEqual({ draft: "Draft", review: "Review" });
      expect(run.agents).toHaveLength(1);
      expect(run.agents[0]!.name).toBe("draft");
      expect(run.agents[0]!.options.project).toBe(project);
      expect(run.agents[0]!.options.returns).toEqual({ kind: "string" });
      expect(run.asks).toHaveLength(1);
      const review = run.asks[0]!;
      expect(review.name).toBe("review");
      expect(review.options.kind).toBe("review");
      expect(review.options.title).toBe(`Publish this draft?\n\n${draft}`);
      expect(review.options.choices).toEqual([
        { value: "Publish", description: "Use this draft as the result." },
        {
          value: "Revise",
          description: "Stop the run and apply it again with notes.",
          requireReason: true,
        },
      ]);
      if (answer.kind === "some" && answer.value.choice === "Publish") {
        expect(run.outcome).toEqual({ kind: "returned", value: draft });
      } else {
        expect(run.outcome).toEqual({ kind: "stopped", reason: "not approved" });
      }
    }
  });
});

describe("workflow source helpers", () => {
  it("derives a safe file name from the first workflow name or fallback", () => {
    expect(suggestedWorkflowFileName('Cox.workflow("release:v2", { version: 1 })')).toBe(
      "release-v2.ts",
    );
    expect(
      suggestedWorkflowFileName(
        'const { workflow } = Cox;\nworkflow("nightly-report", { version: 1 }, Effect.void);',
      ),
    ).toBe("nightly-report.ts");
    expect(suggestedWorkflowFileName("no definition here", "my-draft.ts")).toBe("my-draft.ts");
    expect(suggestedWorkflowFileName("no definition here")).toBe("workflow.ts");
  });

  it("reads every workflow name and identifies triggers", () => {
    const source = `workflow("one", { version: 1 }, Effect.void);\nCox.workflow("two", { version: 1 }, Effect.void);`;
    expect(workflowNamesFromSource(source)).toEqual(["one", "two"]);
    expect(workflowNameFromSource(source)).toBe("one");
    expect(workflowNameFromSource("no workflow")).toBeNull();
    expect(inferTriggerChoice('triggers: [Cox.pullRequests.opened({ project: "/p" })]')).toBe(
      "pullRequests",
    );
    expect(inferTriggerChoice('triggers: [Cox.daily("09:00")]')).toBe("schedule");
    expect(inferTriggerChoice('triggers: [Cox.every("1 hour")]')).toBe("schedule");
    expect(inferTriggerChoice('triggers: [Cox.webhook("in")]')).toBe("webhook");
    expect(inferTriggerChoice("workflow('plain', { version: 1 }, Effect.void)")).toBe("manual");
  });

  it("validates workflow file names", () => {
    expect(isWorkflowFileName("release.ts")).toBe(true);
    expect(isWorkflowFileName("team.release-1.mts")).toBe(true);
    expect(isWorkflowFileName(".hidden.ts")).toBe(false);
    expect(isWorkflowFileName("nested/release.ts")).toBe(false);
    expect(isWorkflowFileName("release.py")).toBe(false);
    expect(isWorkflowFileName("")).toBe(false);
  });
});

describe("agent proposals", () => {
  it("extracts the source inside a cox-workflow fence, including a new workflow name", () => {
    const reply = `Here is a new workflow:
\`\`\`cox-workflow
const { workflow } = Cox;

workflow("new-triage", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* log("done", "ok");
}));
\`\`\`
Save it as new-triage.ts after review.`;
    const source = extractWorkflowProposal(reply);
    expect(source).toContain('workflow("new-triage"');
    expect(source).not.toContain("```");
    expect(workflowNameFromSource(source ?? "")).toBe("new-triage");
    expect(suggestedWorkflowFileName(source ?? "")).toBe("new-triage.ts");
  });

  it("prefers a cox-workflow block over ordinary code blocks", () => {
    const reply = `Run this shell check:
\`\`\`sh
npm test
\`\`\`
Then use:
\`\`\`cox-workflow
workflow("chosen", { version: 1 }, Effect.void);
\`\`\`
And an example:
\`\`\`ts
workflow("other", { version: 1 }, Effect.void);
\`\`\``;
    expect(extractWorkflowProposal(reply)).toBe('workflow("chosen", { version: 1 }, Effect.void);');
  });

  it("accepts a typed code block or raw source and rejects prose without source", () => {
    expect(
      extractWorkflowProposal(
        'Updated:\n```ts\nworkflow("typed", { version: 2 }, Effect.void);\n```',
      ),
    ).toBe('workflow("typed", { version: 2 }, Effect.void);');
    expect(extractWorkflowProposal('workflow("raw", { version: 1 }, Effect.void);')).toBe(
      'workflow("raw", { version: 1 }, Effect.void);',
    );
    expect(extractWorkflowProposal("I cannot draft that workflow.")).toBeNull();
    expect(extractWorkflowProposal("   ")).toBeNull();
  });
});

describe("drafting chat prompt", () => {
  it("includes the user request, current source, trigger, project destination and Cox DSL guide", () => {
    const prompt = buildWorkflowDraftingPrompt({
      request: "Add an approval step before publishing.",
      trigger: "pullRequests",
      destination: "project",
      project,
      projectId: "project-1",
      fileName: "pr-triage.ts",
      existingSource: 'workflow("pr-triage", { version: 1 }, Effect.void);',
      workflowName: "pr-triage",
    });
    expect(prompt).toContain("Add an approval step before publishing.");
    expect(prompt).toContain("When a pull request opens");
    expect(prompt).toContain("pullRequests.opened");
    expect(prompt).toContain("Destination: project");
    expect(prompt).toContain(`Project: ${project}`);
    expect(prompt).toContain("Project id: project-1");
    expect(prompt).toContain("Target file: pr-triage.ts");
    expect(prompt).toContain("Current workflow name: pr-triage");
    expect(prompt).toContain('workflow("pr-triage", { version: 1 }, Effect.void);');
    expect(prompt).toContain(WORKFLOW_DSL_GUIDE);
    expect(prompt).toContain("cox-workflow");
    expect(prompt).toContain("Do not edit files");
    expect(prompt).toContain("new workflow name");
  });

  it("asks for a new name and no existing source for a new project workflow", () => {
    const prompt = buildWorkflowDraftingPrompt({
      request: "Run a report each morning.",
      trigger: "schedule",
      project,
      projectId: "project-1",
    });
    expect(prompt).toContain("Destination: project");
    expect(prompt).toContain("No existing workflow source. Propose a new workflow.");
    expect(prompt).toContain("Propose a clear workflow name");
    expect(prompt).toContain('Cox.daily("09:00")');
    expect(prompt).toContain("cox-workflow");
    expect(prompt).not.toContain("Current workflow source:");
  });

  it("marks a global draft without claiming its chat project as the destination", () => {
    const prompt = buildWorkflowDraftingPrompt({
      request: "Summarize releases every Friday.",
      trigger: "manual",
      destination: "global",
      project,
      projectId: "project-1",
      fileName: "release-summary.ts",
    });
    expect(prompt).toContain("Destination: global");
    expect(prompt).toContain("Target file: release-summary.ts");
    expect(prompt).toContain(`Agent step project folder: ${project}`);
    expect(prompt).not.toContain("Project id:");
    expect(prompt).not.toMatch(/^Project: /m);
  });
});
