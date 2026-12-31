import {
  type KnowledgeChange,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  type TaskAttachment,
  ProjectId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationDispatchCommandError,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { dispatchedCommands } from "../../../test/fakeEnvironment";
import {
  answerRpc,
  ENVIRONMENT_ID,
  openWorkflowApp,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/workflowApp";
import { setLanguagePreference } from "../../i18n";
import { useTaskCenter } from "./taskViewEvents";
import { openKnowledge } from "./knowledgeEvents";

it("keeps notes inert and sends one previewed request without taking ownership or leaking another turn", async () => {
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const main = threadWithHistory("context", 2);
  const at = "2026-01-01T00:00:00Z";
  const id = "7ae88eca-fb84-438c-9f56-50739a06fea8";
  const file: TaskAttachment = {
    type: "file",
    id: "d6ff1cf4-b38b-45a3-b7e6-f03bd990a2e4",
    name: "layout.txt",
    mimeType: "text/plain",
    sizeBytes: 4,
  };
  const copy = { ...file, id: `pending-${file.id}-txt` };
  using _copies = answerRpc(
    WS_METHODS.projectsPrepareTaskAttachments,
    (input: { projectId: string; taskId: string; attachmentIds: string[] }) => {
      expect(input).toEqual({ projectId: PROJECT_ID, taskId: id, attachmentIds: [file.id] });
      return Effect.succeed([copy]);
    },
  );
  using _delete = answerRpc(WS_METHODS.attachmentsDelete, () => Effect.succeed({}));
  const changes: KnowledgeChange[] = [];
  const launches: unknown[] = [];
  const data: KnowledgeSnapshot = {
    revision: "a",
    taskRoles: [
      {
        id,
        name: "Reviewer",
        instructions: "Only inspect",
        model: null,
        runtimeMode: "approval-required",
        worktree: false,
        concurrency: 1,
        budget: 20000,
        skills: [],
        shortcuts: [{ id, name: "Check UI", text: "Check touch targets" }],
      },
    ],
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    entries: [
      {
        id,
        title: "One request",
        body: "Inspect only",
        kind: "todo",
        done: false,
        author: "user",
        source: null,
        category: "",
        priority: "normal",
        createdAt: at,
        updatedAt: at,
        planId: null,
        threadId: main.id,
        dependsOn: [],
        comments: [],
        personal: false,
        shared: false,
        task: {
          attachments: [file],
          executions: [{ threadId: main.id, messageId: "context-user-0" }],
        },
      },
    ],
  };
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(
    WS_METHODS.projectsKnowledgeWrite,
    ({ change }: { change: KnowledgeChange }) => {
      changes.push(change);
      return Effect.succeed(data);
    },
  );
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (input: unknown) => {
    launches.push(input);
    return Effect.succeed({ sequence: 1 });
  });
  const teams: unknown[] = [];
  await using app = await openWorkflowApp({
    route: "/",
    threads: [main],
    studio: (input) => {
      if (input.action === "taskTeam") {
        teams.push(input);
        return { runId: "team-one" };
      }
      return {};
    },
  });
  using _close = { [Symbol.dispose]: () => useTaskCenter.setState({ target: null }) };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Teams").click();
  await expect.poll(() => app.router.state.location.pathname).toBe("/tasks");
  await expect.element(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("dialog", { name: "Tasks", exact: true }))
    .not.toBeInTheDocument();
  await button("One request").click();
  await expect.poll(() => app.router.state.location.search.task).toBe(id);
  await expect.element(page.getByText("Answer 0 for context.", { exact: false })).toBeVisible();
  expect(page.getByText("Answer 1 for context.", { exact: false }).query()).toBeNull();
  const message = page.getByRole("textbox", { name: "Task message" });
  await message.fill("@Codex wait");
  await button("Post note").click();
  await expect.poll(() => changes.length).toBe(1);
  expect(changes[0]).toMatchObject({ action: "note", text: "@Codex wait" });
  await message.fill("Review the tests only");
  await page.getByRole("combobox", { name: "Agent", exact: true }).selectOptions("codex");
  await button("Preview").click();
  expect(launches).toHaveLength(0);
  await button("Send request").click();
  await expect.poll(() => changes.length).toBe(2);
  expect(changes[1]).toMatchObject({
    action: "assign",
    id,
    request: { text: "Review the tests only" },
  });
  expect(launches).toMatchObject([
    {
      runtimeMode: "approval-required",
      initialMessage: {
        text: expect.stringContaining("Review the tests only"),
        attachments: [copy],
      },
    },
  ]);
  expect(app.router.state.location.pathname).not.toContain(main.id);
  await button("Reply").click();
  await message.fill("What about the footer?");
  await button("Preview").click();
  await button("Send request").click();
  await expect.poll(() => changes.length).toBe(3);
  expect(dispatchedCommands()).toMatchObject([
    {
      type: "message.dispatch",
      threadId: main.id,
      attachments: [copy],
      text: expect.stringContaining("What about the footer?"),
    },
  ]);
  await button("@Reviewer · Check UI").click();
  await page.getByRole("checkbox", { name: "Include in handoff" }).click();
  await button("Preview").click();
  expect(launches).toHaveLength(1);
  await button("Send request").click();
  await expect.poll(() => changes.length).toBe(5);
  expect(changes[3]).toMatchObject({ action: "reserve", roleId: id });
  expect(changes[4]).toMatchObject({
    action: "assign",
    request: { roleId: id, text: "Check touch targets" },
  });
  expect(launches[1]).toMatchObject({
    initialMessage: { text: expect.stringContaining("Answer 0 for context."), attachments: [copy] },
  });
  expect(JSON.stringify(launches[1])).not.toContain("Answer 1 for context.");
  await message.fill("Do a second pass");
  await page.getByText("Team and workflows", { exact: true }).click();
  await page.getByRole("checkbox", { name: /Reviewer/ }).click();
  await page.getByRole("textbox", { name: "Reviewer", exact: true }).fill("Check touch only");
  await button("Preview team").click();
  expect(teams).toHaveLength(0);
  await button("Start team").click();
  await expect.poll(() => changes.length).toBe(6);
  expect(teams).toMatchObject([
    {
      revision: "a",
      team: {
        lead: null,
        mode: "parallel",
        taskId: id,
        attachmentIds: [file.id],
        participants: [
          { name: "Reviewer", assignment: "Check touch only", runtimeMode: "approval-required" },
        ],
      },
    },
  ]);
  expect(changes[5]).toMatchObject({ action: "run", runId: "team-one", id });
  expect(launches).toHaveLength(2);
  await button("Save result").click();
  const result = page.getByRole("dialog", { name: "Save result" });
  await result.getByRole("combobox", { name: "Save as" }).selectOptions("decision");
  expect(changes).toHaveLength(6);
  await result.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => changes.length).toBe(7);
  expect(changes[6]).toMatchObject({
    type: "task",
    id,
    action: "saveResult",
    kind: "decision",
    body: expect.stringContaining("Answer 0 for context."),
    source: { threadId: main.id, messageId: "context-assistant-0" },
  });
  expect(JSON.stringify(changes[6])).not.toContain("Answer 1 for context.");
  expect(launches).toHaveLength(2);
});

it("routes an old knowledge link and same-ID project summaries to the correct task without losing the filter", async () => {
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const other = ProjectId.make("other-project");
  const thread = threadWithHistory("previous", 1);
  const id = "37f6fbde-bc94-4804-a037-c72afb647f06";
  const at = "2026-01-01T00:00:00Z";
  const item: KnowledgeEntry = {
    id,
    title: "Shared task",
    body: "",
    kind: "todo",
    category: "",
    done: false,
    author: "user",
    source: null,
    priority: "normal",
    createdAt: at,
    updatedAt: at,
    planId: null,
    threadId: null,
    dependsOn: [],
    comments: [],
    personal: false,
    shared: false,
  };
  using _read = answerRpc(
    WS_METHODS.projectsKnowledgeRead,
    ({ projectId }: { projectId: ProjectId }) =>
      Effect.succeed({
        entries: [{ ...item, body: projectId === other ? "Second checkout" : "First checkout" }],
        revision: "a",
        pins: [],
        memoryEnabled: false,
        repositoryEnabled: false,
        toolsEnabled: true,
      }),
  );
  using _list = answerRpc(WS_METHODS.projectsTaskList, () =>
    Effect.succeed([
      {
        id,
        title: item.title,
        done: false,
        priority: "normal",
        plan: null,
        blocked: false,
        task: {},
      },
    ]),
  );
  await using app = await openWorkflowApp({
    route: `/${ENVIRONMENT_ID}/${thread.id}`,
    threads: [thread],
    projects: [
      { id: PROJECT_ID, title: "First", workspaceRoot: "/first" },
      { id: other, title: "Second", workspaceRoot: "/second" },
    ],
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect.element(button("Project knowledge")).toBeVisible();
  openKnowledge({ environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID, entryId: id });
  const sheet = page.getByRole("dialog", { name: item.title });
  await sheet.getByRole("button", { name: "Task details" }).click();
  await expect.element(sheet.getByText("First checkout")).toBeVisible();
  await sheet.getByRole("button", { name: "Back", exact: true }).click();
  await page
    .getByRole("main")
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOptions("");
  const search = page.getByRole("searchbox", { name: "Search tasks" });
  await search.fill("Second");
  await page.getByRole("button", { name: /Shared task Second/ }).click();
  await expect.poll(() => app.router.state.location.search.project).toBe(other);
  await sheet.getByRole("button", { name: "Task details" }).click();
  await expect.element(sheet.getByText("Second checkout")).toBeVisible();
  await sheet.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(search).toHaveValue("Second");
  await expect
    .element(page.getByRole("button", { name: /Shared task First/ }))
    .not.toBeInTheDocument();
});

it.each(["save", "retry", "assigned"])(
  "charges only the successful turn, creating one task across %s",
  async (flow) => {
    setLanguagePreference("en");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    const changes: KnowledgeChange[] = [];
    const launches: unknown[] = [];
    using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (input: unknown) => {
      launches.push(input);
      if (flow === "retry" && launches.length === 1)
        return Effect.fail(
          new OrchestrationDispatchCommandError({ message: "Provider unavailable" }),
        );
      return Effect.succeed({ sequence: 1 });
    });
    const id = "7ae88eca-fb84-438c-9f56-50739a06fea8";
    const at = "2026-01-01T00:00:00Z";
    const role = {
      id: "e956b6e6-33a2-476b-9956-5de8e4418d0a",
      name: "QA",
      instructions: "Inspect tap targets",
      model: null,
      runtimeMode: "approval-required",
      worktree: false,
      skills: [],
      shortcuts: [],
      concurrency: 1,
      budget: null,
    } as const;
    let data: KnowledgeSnapshot = {
      entries: [],
      ...(flow === "assigned" ? { globalTaskRoles: [role] } : {}),
      revision: "0",
      pins: [],
      toolsEnabled: true,
      memoryEnabled: false,
      repositoryEnabled: false,
    };
    using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
    using _write = answerRpc(
      WS_METHODS.projectsKnowledgeWrite,
      ({ change, revision }: { change: KnowledgeChange; revision: string }) => {
        expect(revision).toBe(data.revision);
        changes.push(change);
        if (change.type === "create") {
          data = {
            ...data,
            revision: "1",
            entries: [
              {
                id,
                title: change.fields.title,
                ...(change.ownerId ? { task: { ownerId: change.ownerId } } : {}),
                body: change.fields.body ?? "",
                kind: "todo",
                done: false,
                author: "user",
                source: null,
                category: "",
                priority: "normal",
                createdAt: at,
                updatedAt: at,
                planId: null,
                threadId: null,
                dependsOn: [],
                comments: [],
                personal: false,
                shared: false,
              },
            ],
          };
        }
        return Effect.succeed(data);
      },
    );
    await using app = await openWorkflowApp({ route: "/" });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Teams").click();
    await button("New task").click();
    const description = page.getByRole("textbox", { name: "Description", exact: true });
    const body = "Repair layout\nKeep the footer visible";
    if (flow === "assigned") {
      await description.fill(body);
      await page.getByRole("combobox", { name: "Task owner" }).selectOptions(role.id);
      await button("Create and run").click();
      await expect.poll(() => changes.length).toBe(4);
      expect(changes[0]).toMatchObject({ type: "create", ownerId: role.id });
      expect(changes[1]).toMatchObject({ type: "task", action: "reserve", roleId: role.id });
      expect(changes[2]).toMatchObject({ action: "assign", request: { roleId: role.id } });
      expect(launches).toMatchObject([
        {
          runtimeMode: "approval-required",
          initialMessage: { text: expect.stringContaining(role.instructions) },
        },
      ]);
      return;
    }
    if (flow === "save") {
      await button("Add title").click();
      await page.getByRole("textbox", { name: "Title", exact: true }).fill("Repair layout");
      await button("Save only").click();
      await expect.element(button("Start task")).toBeVisible();
      expect(launches).toHaveLength(0);
      await button("Start task").click();
    } else {
      await expect.element(description).toHaveFocus();
      await description.fill("  \n ");
      await expect.element(button("Save only")).toBeDisabled();
      await expect.element(button("Create and run")).toBeDisabled();
      await description.fill(`  \n${body}  `);
      await button("Create and run").click();
      await expect.element(page.getByRole("alert")).toHaveTextContent("Provider unavailable");
      expect(launches).toHaveLength(1);
    }
    expect(changes.map((c) => c.type)).toEqual(["create"]);
    expect(changes[0]).toMatchObject({
      fields: { title: "Repair layout", body: flow === "save" ? "" : body },
    });
    expect(dispatchedCommands()).toHaveLength(0);
    await page
      .getByRole("dialog", { name: "Start task" })
      .getByRole("button", { name: "Start task" })
      .click();
    await expect.poll(() => changes.length).toBe(3);
    expect(changes[1]).toMatchObject({ type: "task", id, action: "assign", fromId: null });
    const assigned = changes[1];
    if (assigned?.type !== "task" || assigned.action !== "assign")
      throw new Error("Missing assignment");
    expect(changes[2]).toMatchObject({
      type: "update",
      id,
      fields: { threadId: assigned.threadId },
    });
    expect(launches).toHaveLength(flow === "save" ? 1 : 2);
    expect(launches.at(-1)).toMatchObject({
      threadId: assigned.threadId,
      initialMessage: {
        messageId: assigned.messageId,
        text: expect.stringContaining(flow === "save" ? "Repair layout" : body),
      },
      projectId: PROJECT_ID,
      workspaceStrategy: { type: "root" },
    });
    await expect.poll(() => app.router.state.location.pathname).toContain(assigned.threadId);
  },
);
