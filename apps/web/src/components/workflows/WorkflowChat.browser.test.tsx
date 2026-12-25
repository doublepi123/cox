import {
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  MessageId,
  ProjectId,
  type OrchestrationV2ConversationMessage,
  type WorkflowStudioEntry,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { dispatchedCommands } from "../../../test/fakeEnvironment";
import {
  ENVIRONMENT_ID,
  openWorkflowApp,
  PROJECT_ID,
  threadWithHistory,
  type FakeThread,
} from "../../../test/workflowApp";
import { proposalDecisionsKey, readProposalDecisions } from "./workflowProposal";

const threadRoute = (threadId: string) => `/${ENVIRONMENT_ID}/${threadId}`;
const instant = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");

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

const sourceEntry: WorkflowStudioEntry = {
  name: "release-check",
  version: 2,
  file: "release-check.ts",
  fingerprint: "release-fp-2",
  schema: { type: "object", properties: { tag: { type: "string" } } },
  description: "Check the release branch before publishing.",
  phases: ["Prepare", "Review"],
  triggers: ["every 1h"],
  enabled: true,
};

const proposalUserRequest = [
  "Workflow request:",
  "Review releases every hour.",
  "",
  "Project: /workspace/render",
  `Project id: ${PROJECT_ID}`,
  "Target file: release-check.ts",
].join("\n");

type ChatMessageFixture = {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
};

const chatThread = (name: string, messages: ReadonlyArray<ChatMessageFixture>): FakeThread => {
  const base = threadWithHistory(name, 1);
  const runId = base.runs[0]!.id;
  const conversation = messages.map((message): OrchestrationV2ConversationMessage => ({
    id: MessageId.make(message.id),
    threadId: base.id,
    runId,
    nodeId: null,
    role: message.role,
    text: message.text,
    attachments: [],
    streaming: false,
    createdAt: instant,
    updatedAt: instant,
    createdBy: message.role === "user" ? "user" : "agent",
    creationSource: message.role === "user" ? "web" : "provider",
  }));
  return { ...base, messages: conversation };
};

type StartCall = Extract<WorkflowStudioInput, { readonly action: "start" }>;
type ThreadCall = Extract<WorkflowStudioInput, { readonly action: "thread" }>;

const startCalls = (calls: ReadonlyArray<WorkflowStudioInput>): StartCall[] =>
  calls.filter((call): call is StartCall => call.action === "start");

const threadCalls = (calls: ReadonlyArray<WorkflowStudioInput>): ThreadCall[] =>
  calls.filter((call): call is ThreadCall => call.action === "thread");

type DispatchCommand = {
  readonly type?: unknown;
  readonly threadId?: unknown;
  readonly text?: unknown;
};

const dispatchedMessages = (): DispatchCommand[] =>
  dispatchedCommands().flatMap((command) => {
    if (typeof command !== "object" || command === null) return [];
    const record = command as Record<string, unknown>;
    return record.type === "message.dispatch"
      ? [{ threadId: record.threadId, text: record.text }]
      : [];
  });

const sourceAssistantText = [
  "Plan: prepare the release, then review it.",
  "```cox-workflow",
  source,
  "```",
].join("\n");

describe("WorkflowChat", () => {
  it("opens the library with this thread and reloads live runs after a launch", async () => {
    const threadId = "thread-library";
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [sourceEntry] };
        if (input.action === "start") return { runId: "run-started" };
        if (input.action === "thread") return { runs: [] };
        return {};
      },
    });
    await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
    await expect.poll(() => threadCalls(calls).length).toBe(1);
    expect(threadCalls(calls)[0]).toEqual({ action: "thread", threadId });

    const chatElement = document.querySelector<HTMLElement>("[data-workflow-chat]");
    expect(chatElement).not.toBeNull();
    const chat = page.elementLocator(chatElement!);
    expect(chat.getByRole("button", { name: "Propose workflow" }).query()).toBeNull();
    await userEvent.click(chat.getByRole("button", { name: "Workflows", exact: true }));
    const library = page.getByRole("dialog", { name: "Workflow library" });
    await expect.element(library).toBeVisible();
    await expect.element(library.getByRole("heading", { name: "release-check" })).toBeVisible();
    await userEvent.click(library.getByRole("button", { name: "Run", exact: true }));

    const launcher = page.getByRole("dialog", { name: "Run release-check" });
    await expect.element(launcher).toBeVisible();
    await expect.element(launcher.getByText("Version 2", { exact: true })).toBeVisible();
    await userEvent.click(launcher.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    expect(startCalls(calls)[0]).toMatchObject({
      workflow: "release-check",
      version: 2,
      fingerprint: "release-fp-2",
      threadId,
    });
    await expect.poll(() => threadCalls(calls).length).toBe(2);
    expect(threadCalls(calls).map((call) => call.threadId)).toEqual([threadId, threadId]);
    await expect.element(launcher).not.toBeInTheDocument();
  });

  it("opens the project tab on the chat's active project instead of an earlier one", async () => {
    const threadId = "thread-project-context";
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      threads: [threadWithHistory(threadId, 1)],
      route: threadRoute(threadId),
      projects: [
        { id: ProjectId.make("project-alpha"), title: "Alpha", workspaceRoot: "/workspace/alpha" },
        { id: PROJECT_ID, title: "Render", workspaceRoot: "/workspace/render" },
      ],
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [sourceEntry] };
        if (input.action === "project") return { files: [] };
        if (input.action === "thread") return { runs: [] };
        return {};
      },
    });
    await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
    const chatElement = document.querySelector<HTMLElement>("[data-workflow-chat]");
    expect(chatElement).not.toBeNull();
    await userEvent.click(
      page.elementLocator(chatElement!).getByRole("button", { name: "Workflows", exact: true }),
    );
    const library = page.getByRole("dialog", { name: "Workflow library" });
    await expect.element(library).toBeVisible();
    await expect.element(library.getByRole("heading", { name: "release-check" })).toBeVisible();

    await userEvent.click(library.getByRole("button", { name: "Projects", exact: true }).first());
    await expect
      .element(library.getByRole("combobox", { name: "Project" }))
      .toHaveTextContent("Render");
    await expect
      .poll(() =>
        calls.some((call) => call.action === "project" && call.projectId === String(PROJECT_ID)),
      )
      .toBe(true);
    expect(
      calls.find((call) => call.action === "project" && call.projectId === "project-alpha"),
    ).toBeUndefined();
    void app;
  });

  it("stays hidden without permission or when workflows are turned off", async () => {
    const deniedCalls: WorkflowStudioInput[] = [];
    {
      const threadId = "thread-hidden-denied";
      await using app = await openWorkflowApp({
        threads: [threadWithHistory(threadId, 1)],
        route: threadRoute(threadId),
        permissions: [AuthOrchestrationReadScope],
        studio: (input) => {
          deniedCalls.push(input);
          return {};
        },
      });
      await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
      expect(document.querySelector("[data-workflow-chat]")).toBeNull();
      expect(deniedCalls).toEqual([]);
    }

    const offCalls: WorkflowStudioInput[] = [];
    {
      const threadId = "thread-hidden-off";
      await using app = await openWorkflowApp({
        threads: [threadWithHistory(threadId, 1)],
        route: threadRoute(threadId),
        settings: { workflowsEnabled: false },
        studio: (input) => {
          offCalls.push(input);
          return {};
        },
      });
      await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
      expect(document.querySelector("[data-workflow-chat]")).toBeNull();
      expect(offCalls).toEqual([]);
    }
  });

  it("keeps the workflow chat read-only without chat operate permission", async () => {
    const threadId = "thread-read-only";
    const thread = chatThread(threadId, [
      { id: `${threadId}-u-1`, role: "user", text: proposalUserRequest },
      { id: `${threadId}-a-1`, role: "assistant", text: sourceAssistantText },
    ]);
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      threads: [thread],
      route: threadRoute(threadId),
      permissions: [AuthOrchestrationReadScope, AuthTerminalOperateScope],
      studio: (input) => {
        calls.push(input);
        return input.action === "thread" ? { runs: [] } : {};
      },
    });
    await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Revise in chat" }));
    await expect
      .element(page.getByRole("textbox", { name: "Describe the workflow you need" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Send request" })).toBeDisabled();
    await expect
      .element(page.getByText("Open a saved chat to ask the agent for a workflow."))
      .toBeVisible();
    expect(dispatchedMessages()).toEqual([]);
  });

  it("keeps a proposal reviewable and editable in chat with its project and destination", async () => {
    const threadId = "thread-source-review";
    const thread = chatThread(threadId, [
      { id: `${threadId}-u-1`, role: "user", text: proposalUserRequest },
      { id: `${threadId}-a-1`, role: "assistant", text: sourceAssistantText },
    ]);
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      threads: [thread],
      route: threadRoute(threadId),
      studio: (input) => {
        calls.push(input);
        if (input.action === "project") return { files: [] };
        if (input.action === "thread") return { runs: [] };
        return {};
      },
    });
    await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
    const card = page.getByRole("group", { name: "Workflow proposal release-check" });
    await expect.element(card).toBeVisible();
    await expect.element(card).toMatchTextContent(/release-check\.ts/);
    await expect.element(card).toMatchTextContent(/Prepare/);
    await expect.element(card).toMatchTextContent(/Review/);
    await expect.element(card).toMatchTextContent(/Check the release branch before publishing\./);
    await expect.element(card).toMatchTextContent(/\/workspace\/render/);
    expect(calls.filter((call) => call.action === "start" || call.action === "catalog")).toEqual(
      [],
    );

    await userEvent.click(card.getByRole("button", { name: "Review & edit" }));
    const author = page.getByRole("dialog", {
      name: "Edit project workflow release-check.ts",
    });
    await expect.element(author).toBeVisible();
    const sourceBox = author.getByRole("textbox", { name: "Workflow source" });
    await expect.element(sourceBox).toBeVisible();
    expect((sourceBox.element() as HTMLTextAreaElement).value).toContain("release-check");
    await expect
      .element(author.getByRole("textbox", { name: "File name" }))
      .toHaveValue("release-check.ts");
    await expect
      .poll(() =>
        calls.some((call) => call.action === "project" && call.projectId === String(PROJECT_ID)),
      )
      .toBe(true);
    await userEvent.click(author.getByRole("button", { name: "Close", exact: true }).first());
    await expect.element(author).not.toBeInTheDocument();

    await userEvent.click(card.getByRole("button", { name: "Edit plan" }));
    await userEvent.fill(
      card.getByRole("textbox", { name: "Plan" }),
      "Run the check daily and add a summary step.",
    );
    await userEvent.click(card.getByRole("button", { name: "Revise in chat" }));
    const request = page.getByRole("textbox", { name: "Describe the workflow you need" });
    await expect.element(request).toHaveValue("Run the check daily and add a summary step.");
    await expect
      .element(page.getByRole("textbox", { name: "Workflow file" }))
      .toHaveValue("release-check.ts");
    await userEvent.click(page.getByRole("button", { name: "Send request" }));
    await expect.poll(() => dispatchedMessages().length).toBe(1);
    const command = dispatchedMessages()[0]!;
    expect(command.threadId).toBe(threadId);
    const prompt = String(command.text ?? "");
    expect(prompt).toContain("Project: /workspace/render");
    expect(prompt).toContain(`Project id: ${PROJECT_ID}`);
    expect(prompt).toContain("Target file: release-check.ts");
    expect(prompt).toContain("Current workflow source to revise:");
    expect(prompt).toContain("Run the check daily and add a summary step.");
    expect(calls.filter((call) => call.action === "start")).toEqual([]);
  });

  it("edits run parameters and plan, opens the launcher with catalog data, and refreshes runs", async () => {
    const threadId = "thread-run-launch";
    const thread = chatThread(threadId, [
      { id: `${threadId}-u-1`, role: "user", text: "Start the release check for v2." },
      {
        id: `${threadId}-a-1`,
        role: "assistant",
        text: [
          "```cox-run",
          JSON.stringify({
            workflow: "release-check",
            input: { tag: "v1.0.0" },
            plan: "Prepare and review the release.",
            models: ["openai/gpt-5"],
            phases: ["Prepare", "Review"],
          }),
          "```",
        ].join("\n"),
      },
    ]);
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      threads: [thread],
      route: threadRoute(threadId),
      studio: (input) => {
        calls.push(input);
        if (input.action === "catalog") return { entries: [sourceEntry] };
        if (input.action === "start") return { runId: "run-started" };
        if (input.action === "thread") return { runs: [] };
        return {};
      },
    });
    await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
    const card = page.getByRole("group", { name: "Workflow run proposal release-check" });
    await expect.element(card).toBeVisible();
    await expect.element(card).toMatchTextContent(/Run release-check/);
    await expect.element(card).toMatchTextContent(/Prepare and review the release\./);
    await expect.element(card).toMatchTextContent(/openai\/gpt-5/);
    await expect.element(card).toMatchTextContent(/Prepare/);
    await expect.poll(() => threadCalls(calls).length).toBe(1);
    expect(calls.some((call) => call.action === "catalog" || call.action === "start")).toBe(false);

    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    await userEvent.fill(
      card.getByRole("textbox", { name: "Workflow input JSON" }),
      '{"tag":"v2.0.0"}',
    );
    await userEvent.fill(card.getByRole("textbox", { name: "Plan" }), "Updated plan for v2.");
    await userEvent.click(card.getByRole("button", { name: "Done", exact: true }));
    await expect.element(card).toMatchTextContent(/Updated plan for v2\./);
    await userEvent.click(card.getByRole("button", { name: "Review & launch" }));
    await expect.poll(() => calls.filter((call) => call.action === "catalog").length).toBe(1);

    const launcher = page.getByRole("dialog", { name: "Run release-check" });
    await expect.element(launcher).toBeVisible();
    await expect.element(launcher.getByText("Version 2", { exact: true })).toBeVisible();
    await expect.element(launcher.getByRole("textbox", { name: "tag" })).toHaveValue("v2.0.0");
    expect(startCalls(calls)).toHaveLength(0);

    await userEvent.click(launcher.getByRole("button", { name: "Run", exact: true }));
    await expect.poll(() => startCalls(calls).length).toBe(1);
    expect(startCalls(calls)[0]).toMatchObject({
      workflow: "release-check",
      version: 2,
      fingerprint: "release-fp-2",
      threadId,
      input: { tag: "v2.0.0" },
    });
    await expect.poll(() => threadCalls(calls).length).toBe(2);
    await expect.element(card).not.toBeInTheDocument();
    await expect.element(launcher).not.toBeInTheDocument();
  });

  it("rejects invalid edited JSON and reports a missing catalog entry", async () => {
    const threadId = "thread-run-invalid";
    const thread = chatThread(threadId, [
      { id: `${threadId}-u-1`, role: "user", text: "Run it." },
      {
        id: `${threadId}-a-1`,
        role: "assistant",
        text: [
          "```cox-run",
          JSON.stringify({ workflow: "release-check", input: { tag: "v1.0.0" } }),
          "```",
        ].join("\n"),
      },
    ]);
    const calls: WorkflowStudioInput[] = [];
    await using app = await openWorkflowApp({
      threads: [thread],
      route: threadRoute(threadId),
      studio: (input) => {
        calls.push(input);
        if (input.action === "thread") return { runs: [] };
        if (input.action === "catalog") return { entries: [] };
        return {};
      },
    });
    await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
    const card = page.getByRole("group", { name: "Workflow run proposal release-check" });
    await expect.element(card).toBeVisible();
    await userEvent.click(card.getByRole("button", { name: "Edit", exact: true }));
    const jsonBox = card.getByRole("textbox", { name: "Workflow input JSON" });
    await userEvent.fill(jsonBox, "{broken");
    await expect
      .element(card.getByRole("alert"))
      .toMatchTextContent(/Enter valid JSON for the workflow input\./);
    await expect.element(card.getByRole("button", { name: "Review & launch" })).toBeDisabled();
    expect(calls.some((call) => call.action === "catalog")).toBe(false);

    await userEvent.fill(jsonBox, '{"tag":"v3"}');
    await userEvent.click(card.getByRole("button", { name: "Review & launch" }));
    await expect.poll(() => calls.filter((call) => call.action === "catalog").length).toBe(1);
    await expect
      .element(card.getByRole("alert"))
      .toMatchTextContent(/No saved workflow named release-check/);
    expect(page.getByRole("dialog", { name: "Run release-check" }).query()).toBeNull();
    expect(calls.some((call) => call.action === "start")).toBe(false);
  });

  it("persists refused and dismissed proposals across remounts and never executes user fences", async () => {
    const threadId = "thread-persist";
    window.localStorage.removeItem(proposalDecisionsKey(String(ENVIRONMENT_ID), threadId));
    const messageText = [
      "```cox-workflow",
      source,
      "```",
      "```cox-run",
      JSON.stringify({ workflow: "release-check", input: { tag: "v1" } }),
      "```",
    ].join("\n");
    const thread = chatThread(threadId, [
      { id: `${threadId}-u-1`, role: "user", text: "propose" },
      { id: `${threadId}-a-1`, role: "assistant", text: messageText },
    ]);
    const firstCalls: WorkflowStudioInput[] = [];
    {
      await using app = await openWorkflowApp({
        threads: [thread],
        route: threadRoute(threadId),
        studio: (input) => {
          firstCalls.push(input);
          return input.action === "thread" ? { runs: [] } : {};
        },
      });
      await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
      const sourceCard = page.getByRole("group", { name: "Workflow proposal release-check" });
      const runCard = page.getByRole("group", {
        name: "Workflow run proposal release-check",
      });
      await expect.element(sourceCard).toBeVisible();
      await expect.element(runCard).toBeVisible();
      await userEvent.click(sourceCard.getByRole("button", { name: "Dismiss" }));
      await expect.element(sourceCard).not.toBeInTheDocument();
      await userEvent.click(runCard.getByRole("button", { name: "Refuse" }));
      await expect.element(runCard).not.toBeInTheDocument();
      expect(
        firstCalls.filter((call) => call.action === "start" || call.action === "catalog"),
      ).toEqual([]);
    }
    const decisions = readProposalDecisions(proposalDecisionsKey(String(ENVIRONMENT_ID), threadId));
    expect(Object.values(decisions).sort()).toEqual(["dismissed", "refused"]);

    {
      const secondCalls: WorkflowStudioInput[] = [];
      await using _app = await openWorkflowApp({
        threads: [thread],
        route: threadRoute(threadId),
        studio: (input) => {
          secondCalls.push(input);
          return input.action === "thread" ? { runs: [] } : {};
        },
      });
      await expect.poll(() => document.querySelector("[data-workflow-chat]")).not.toBeNull();
      await expect
        .element(page.getByRole("group", { name: "Workflow proposal release-check" }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("group", { name: "Workflow run proposal release-check" }))
        .not.toBeInTheDocument();
      expect(
        secondCalls.filter((call) => call.action === "start" || call.action === "catalog"),
      ).toEqual([]);
    }

    const userThreadId = "thread-user-fence";
    const userOnlyThread = chatThread(userThreadId, [
      { id: `${userThreadId}-u-1`, role: "user", text: messageText },
    ]);
    const userCalls: WorkflowStudioInput[] = [];
    await using _app = await openWorkflowApp({
      threads: [userOnlyThread],
      route: threadRoute(userThreadId),
      studio: (input) => {
        userCalls.push(input);
        return input.action === "thread" ? { runs: [] } : {};
      },
    });
    await expect.poll(() => document.querySelector("[data-workflow-chat]")).not.toBeNull();
    await expect
      .element(page.getByRole("group", { name: "Workflow proposal release-check" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("group", { name: "Workflow run proposal release-check" }))
      .not.toBeInTheDocument();
    expect(
      userCalls.filter((call) => call.action === "start" || call.action === "catalog"),
    ).toEqual([]);
  });

  it("stays usable in a narrow phone viewport", async () => {
    const threadId = "thread-phone";
    const thread = chatThread(threadId, [
      { id: `${threadId}-u-1`, role: "user", text: proposalUserRequest },
      { id: `${threadId}-a-1`, role: "assistant", text: sourceAssistantText },
    ]);
    await using app = await openWorkflowApp({
      width: 360,
      height: 720,
      threads: [thread],
      route: threadRoute(threadId),
      studio: (input) => {
        if (input.action === "project") return { files: [] };
        if (input.action === "thread") return { runs: [] };
        return {};
      },
    });
    await expect.element(app.screen.getByText(`Answer 0 for ${threadId}.`)).toBeVisible();
    const card = page.getByRole("group", { name: "Workflow proposal release-check" });
    await expect.element(card).toBeVisible();
    const review = card.getByRole("button", { name: "Review & edit" });
    await expect.element(review).toBeVisible();
    await userEvent.click(review);
    await expect
      .element(page.getByRole("dialog", { name: "Edit project workflow release-check.ts" }))
      .toBeVisible();
  });
});
