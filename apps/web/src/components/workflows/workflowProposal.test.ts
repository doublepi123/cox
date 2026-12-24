import { describe, expect, it } from "vite-plus/test";

import {
  buildWorkflowChatPrompt,
  extractWorkflowPlanContext,
  parseLatestWorkflowProposals,
  parseProposalDecisions,
  parseWorkflowInputJson,
  persistProposalDecisions,
  proposalDecisionsKey,
  readProposalDecisions,
  summarizeWorkflowSource,
  type WorkflowChatMessage,
} from "./workflowProposal";

const source = `const { workflow, agent, log } = Cox;

workflow(
  "release-check",
  {
    version: 1,
    description: "Check the release branch before publishing.",
    payload: Schema.Struct({ tag: Schema.String }),
    returns: Schema.String,
    triggers: [Cox.every("1 hour")],
    phases: ["Prepare", "Review"],
    stepPhases: { prepare: "Prepare", review: "Review" },
  },
  Effect.fn(function* (payload) {
    yield* log("start", "Checking " + payload.tag);
    return yield* agent("prepare", { project: "/repo", brief: "Check the release" });
  }),
);
`;

const userMessage = (id: string, text: string): WorkflowChatMessage => ({
  id,
  role: "user",
  text,
});

const assistantMessage = (
  id: string,
  text: string,
  overrides: Partial<WorkflowChatMessage> = {},
): WorkflowChatMessage => ({
  id,
  role: "assistant",
  text,
  ...overrides,
});

describe("summarizeWorkflowSource", () => {
  it("reads the workflow declaration and phase mapping", () => {
    expect(summarizeWorkflowSource(source)).toEqual({
      name: "release-check",
      description: "Check the release branch before publishing.",
      phases: ["Prepare", "Review"],
      stepPhases: { prepare: "Prepare", review: "Review" },
      trigger: "schedule",
    });
  });

  it("uses step phases when no separate phase list is declared", () => {
    const summary = summarizeWorkflowSource(`workflow("demo", {
      stepPhases: { draft: "Draft", publish: "Publish" },
    }, Effect.fn(function* () {}));`);
    expect(summary.name).toBe("demo");
    expect(summary.phases).toEqual(["Draft", "Publish"]);
  });
});

describe("parseLatestWorkflowProposals", () => {
  it("parses the latest assistant turn and keeps the original project and file across revisions", () => {
    const firstPrompt = userMessage(
      "u-1",
      [
        "Workflow request:",
        "Review releases every hour.",
        "",
        "Project: /workspace/cox",
        "Project id: project-1",
        "Target file: release-check.ts",
      ].join("\n"),
    );
    const firstReply = assistantMessage(
      "a-1",
      [`Plan: prepare the tag, then review it.`, "```cox-workflow", source, "```"].join("\n"),
    );
    const revisionPrompt = userMessage("u-2", "Make the trigger daily instead.");
    const secondReply = assistantMessage(
      "a-2",
      [
        "Plan: prepare the tag, then review it daily.",
        "```cox-workflow",
        source.replace('every("1 hour")', 'daily("09:00")'),
        "```",
      ].join("\n"),
    );

    const proposals = parseLatestWorkflowProposals([
      firstPrompt,
      firstReply,
      revisionPrompt,
      secondReply,
    ]);

    expect(proposals).toHaveLength(1);
    const proposal = proposals[0]!;
    expect(proposal.kind).toBe("source");
    if (proposal.kind !== "source") return;
    expect(proposal.id).not.toBe("");
    expect(proposal.name).toBe("release-check");
    expect(proposal.file).toBe("release-check.ts");
    expect(proposal.projectId).toBe("project-1");
    expect(proposal.projectPath).toBe("/workspace/cox");
    expect(proposal.phases).toEqual(["Prepare", "Review"]);
    expect(proposal.plan).toBe("Plan: prepare the tag, then review it daily.");
    expect(proposal.source).toContain('daily("09:00")');

    const repeated = parseLatestWorkflowProposals([
      firstPrompt,
      firstReply,
      revisionPrompt,
      secondReply,
    ]);
    expect(repeated[0]?.id).toBe(proposal.id);
  });

  it("treats assistant proposals as inert and ignores user or streaming fences", () => {
    const userWithFence = userMessage(
      "u-1",
      ["Please do this:", "```cox-workflow", source, "```"].join("\n"),
    );
    expect(parseLatestWorkflowProposals([userWithFence])).toEqual([]);

    const streaming = assistantMessage("a-1", ["```cox-workflow", source, "```"].join("\n"), {
      streaming: true,
    });
    expect(parseLatestWorkflowProposals([userMessage("u-2", "hello"), streaming])).toEqual([]);

    const olderReply = assistantMessage("a-old", ["```cox-workflow", source, "```"].join("\n"));
    expect(
      parseLatestWorkflowProposals([
        userMessage("u-old", "first"),
        olderReply,
        userMessage("u-1", "next"),
      ]),
    ).toEqual([]);
  });

  it("parses valid cox-run JSON and drops malformed run proposals", () => {
    const message = assistantMessage(
      "a-1",
      [
        "Plan: start the release check with the new tag.",
        "```cox-run",
        JSON.stringify({
          workflow: "release-check",
          input: { tag: "v1.2.3" },
          plan: "Validate tag v1.2.3 and review the report.",
          models: ["openai/gpt-5", "openai/gpt-5", ""],
          phases: ["Prepare", "Review"],
        }),
        "```",
        "```cox-run",
        "{ not json",
        "```",
        "```cox-run",
        JSON.stringify({ input: {} }),
        "```",
        "```cox-run",
        JSON.stringify({ workflow: "release-check" }),
        "```",
        "```cox-run",
        JSON.stringify({ workflow: "release-check", input: {}, models: "single" }),
        "```",
      ].join("\n"),
    );

    const proposals = parseLatestWorkflowProposals([userMessage("u-1", "run it"), message]);
    expect(proposals).toHaveLength(1);
    const proposal = proposals[0]!;
    expect(proposal.kind).toBe("run");
    if (proposal.kind !== "run") return;
    expect(proposal.workflow).toBe("release-check");
    expect(proposal.input).toEqual({ tag: "v1.2.3" });
    expect(proposal.plan).toBe("Validate tag v1.2.3 and review the report.");
    expect(proposal.models).toEqual(["openai/gpt-5"]);
    expect(proposal.phases).toEqual(["Prepare", "Review"]);
  });

  it("accepts optional destination hints in fence info and run JSON", () => {
    const message = assistantMessage(
      "a-1",
      [
        "```cox-workflow file=chat-release.ts projectId=project-9",
        source,
        "```",
        "```cox-run",
        JSON.stringify({
          workflow: "release-check",
          input: null,
          projectId: "project-9",
          projectPath: "/workspace/other",
          file: "other.ts",
        }),
        "```",
      ].join("\n"),
    );
    const proposals = parseLatestWorkflowProposals([message]);
    expect(proposals).toHaveLength(2);
    const [first, second] = proposals;
    expect(first?.kind).toBe("source");
    if (first?.kind === "source") {
      expect(first.file).toBe("chat-release.ts");
      expect(first.projectId).toBe("project-9");
    }
    expect(second?.kind).toBe("run");
    if (second?.kind === "run") {
      expect(second.input).toBeNull();
      expect(second.projectPath).toBe("/workspace/other");
      expect(second.file).toBe("other.ts");
    }
  });
});

describe("workflow plan context", () => {
  it("keeps project and destination from earlier user messages and applies fallback", () => {
    const context = extractWorkflowPlanContext(
      [
        userMessage("u-1", "Project: /repo\nProject id: p-1\nTarget file: check.ts"),
        userMessage("u-2", "make it faster"),
      ],
      { projectPath: "/fallback", file: "fallback.ts" },
    );
    expect(context).toEqual({
      projectId: "p-1",
      projectPath: "/repo",
      file: "check.ts",
    });

    expect(
      extractWorkflowPlanContext([userMessage("u-1", "Target file: notes.txt")], {
        projectId: "p-2",
      }),
    ).toEqual({ projectId: "p-2" });
  });

  it("keeps an explicit global destination above project fallbacks and follow-ups", () => {
    const prompt = buildWorkflowChatPrompt({
      request: "Summarize new issues every morning.",
      file: "issue-summary.ts",
    });
    expect(prompt).toContain("Destination: global");
    expect(
      extractWorkflowPlanContext(
        [userMessage("u-1", prompt), userMessage("u-2", "Make it hourly.")],
        { projectId: "p-1", projectPath: "/workspace/project", file: "fallback.ts" },
      ),
    ).toEqual({ file: "issue-summary.ts" });
    expect(
      extractWorkflowPlanContext(
        [
          userMessage(
            "u-3",
            "Destination: global\nProject: /ignored\nProject id: p-ignored\nTarget file: global-check.ts",
          ),
        ],
        { projectId: "p-1", projectPath: "/workspace/project" },
      ),
    ).toEqual({ file: "global-check.ts" });
  });

  it("clears fallback project context when the prompt names no project", () => {
    expect(
      extractWorkflowPlanContext(
        [userMessage("u-1", "Project id: none\nTarget file: global-check.ts")],
        { projectId: "p-1", projectPath: "/workspace/project" },
      ),
    ).toEqual({ file: "global-check.ts" });
    expect(
      extractWorkflowPlanContext([userMessage("u-1", "Project: none")], {
        projectId: "p-1",
        projectPath: "/workspace/project",
      }),
    ).toEqual({});
  });
});

describe("proposal decisions", () => {
  it("parses, persists and reloads dismissed and refused proposals per thread", () => {
    const key = proposalDecisionsKey("laptop", "thread-1");
    expect(key).not.toBe(proposalDecisionsKey("laptop", "thread-2"));
    expect(parseProposalDecisions("not json")).toEqual({});
    expect(parseProposalDecisions(JSON.stringify({ a: "dismissed", b: "weird", c: 3 }))).toEqual({
      a: "dismissed",
    });

    const stored = new Map<string, string>();
    const storage = {
      getItem: (name: string) => stored.get(name) ?? null,
      setItem: (name: string, value: string) => {
        stored.set(name, value);
      },
    };
    persistProposalDecisions(key, { "a-1:source:0:abc": "dismissed" }, storage);
    persistProposalDecisions(
      key,
      { "a-1:source:0:abc": "dismissed", "a-1:run:1:def": "refused" },
      storage,
    );
    expect(readProposalDecisions(key, storage)).toEqual({
      "a-1:source:0:abc": "dismissed",
      "a-1:run:1:def": "refused",
    });
  });
});

describe("workflow chat prompt", () => {
  it("names the project, destination file and existing source and asks for review-only proposals", () => {
    const prompt = buildWorkflowChatPrompt({
      request: "Review releases every weekday.",
      projectId: "project-1",
      projectPath: "/workspace/cox",
      file: "release-check.ts",
      existingSource: source,
      existingWorkflowName: "release-check",
    });
    expect(prompt).toContain("Project: /workspace/cox");
    expect(prompt).toContain("Project id: project-1");
    expect(prompt).toContain("Target file: release-check.ts");
    expect(prompt).toContain("Existing workflow name: release-check");
    expect(prompt).toContain("Current workflow source to revise:");
    expect(prompt).toContain("cox-workflow");
    expect(prompt).toContain("cox-run");
    expect(prompt).toContain("Never execute a workflow or a command yourself.");
  });

  it("round-trips its context markers through the plan context reader", () => {
    const prompt = buildWorkflowChatPrompt({
      request: "Do the thing",
      projectId: "p-3",
      projectPath: "/repo",
      file: "thing.ts",
    });
    expect(extractWorkflowPlanContext([userMessage("u-1", prompt)])).toEqual({
      projectId: "p-3",
      projectPath: "/repo",
      file: "thing.ts",
    });
  });
});

describe("parseWorkflowInputJson", () => {
  it("validates edited input parameters", () => {
    expect(parseWorkflowInputJson('{"tag":"v1"}')).toEqual({ value: { tag: "v1" } });
    expect(parseWorkflowInputJson("null")).toEqual({ value: null });
    expect(parseWorkflowInputJson("[")).toBeNull();
    expect(parseWorkflowInputJson('{"tag":}')).toBeNull();
  });
});
