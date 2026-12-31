import {
  KnowledgeError,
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

it("shows the latest stopped team run, searches both titles and archives only the filtered board", async () => {
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const at = "2026-01-01T00:00:00Z";
  const raw = "Please fix the layout when a project has many tasks and verify on mobile";
  const title = "Fix the mobile task layout";
  const task: KnowledgeEntry = {
    id: "37f6fbde-bc94-4804-a037-c72afb647f09",
    kind: "todo",
    title: raw,
    body: raw,
    category: "",
    done: true,
    author: "user",
    priority: "normal",
    source: null,
    createdAt: at,
    updatedAt: at,
    planId: null,
    threadId: null,
    dependsOn: [],
    comments: [],
    personal: false,
    shared: false,
  };
  const stopped = {
    ...task,
    id: "37f6fbde-bc94-4804-a037-c72afb647f10",
    title: "Check upstream changes",
    body: "",
    done: false,
    task: { runs: [{ id: "team-check", title: "Delivery", at }] },
  };
  const other = {
    ...task,
    id: "37f6fbde-bc94-4804-a037-c72afb647f11",
    title: "Review the release notes",
    body: "",
  };
  let data: KnowledgeSnapshot = {
    revision: "r1",
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    entries: [stopped, task, other],
    taskTitles: { [task.id]: title },
  };
  const changes: KnowledgeChange[] = [];
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(
    WS_METHODS.projectsKnowledgeWrite,
    ({ change }: { change: KnowledgeChange }) => {
      changes.push(change);
      if (change.type === "archiveCompleted") {
        data = {
          ...data,
          revision: "r2",
          entries: data.entries.map((item) =>
            change.ids.includes(item.id) ? { ...item, task: { archivedAt: at } } : item,
          ),
        };
      }
      return Effect.succeed(data);
    },
  );
  await using app = await openWorkflowApp({
    route: `/tasks?env=${ENVIRONMENT_ID}&project=${PROJECT_ID}`,
    width: 1440,
    height: 900,
    projects: [{ id: PROJECT_ID, title: "Product", workspaceRoot: "/product" }],
    snapshot: {
      workflows: [],
      questions: [],
      runs: [
        {
          workflow: "cox-task-team",
          runId: "team-check",
          version: 1,
          title: "Delivery",
          status: "stopped",
          detail: "Missing isolated workspace",
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          startedAt: at,
          updatedAt: at,
          endedAt: at,
        },
      ],
    },
  });
  const main = app.screen.getByRole("main");
  const search = main.getByRole("searchbox", { name: "Search tasks" });
  const button = (name: string) => main.getByRole("button", { name, exact: true });
  await expect.element(main.getByText("Failed", { exact: true })).toBeVisible();
  await button("Filters and view").click();
  await expect.element(button("Archive completed (2)")).toBeVisible();
  await button(stopped.title).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Missing isolated workspace")).toBeVisible();
  await expect.element(button(stopped.title)).toBeVisible();
  expect(button(stopped.title).element().getBoundingClientRect().right).toBeLessThanOrEqual(
    dialog.element().getBoundingClientRect().left,
  );
  const listSearch = search.element();
  await page.viewport(390, 844);
  await expect.element(dialog).toBeVisible();
  await expect.poll(() => listSearch.getBoundingClientRect().width).toBe(0);
  expect(listSearch.isConnected).toBe(true);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(button(stopped.title)).toBeVisible();
  await page.viewport(1440, 900);
  await search.fill("many tasks");
  await expect.element(button(title)).toBeVisible();
  expect(main.getByText(raw).query()).toBeNull();
  await button(title).click();
  await dialog.getByRole("button", { name: "Task details" }).click();
  await expect.element(dialog.getByText(raw, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await search.fill("");
  await button("Board").click();
  await expect.element(main.getByText("Failed", { exact: true })).toBeVisible();
  await expect.element(button(title)).toBeVisible();
  await page.viewport(390, 844);
  await search.fill("mobile task layout");
  const archive = button("Archive completed (1)");
  await expect.element(archive).toBeVisible();
  await archive.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
  await expect.element(button(title)).not.toBeInTheDocument();
  expect(changes).toEqual([{ type: "archiveCompleted", ids: [task.id] }]);
  await search.fill("");
  await expect.element(button(other.title)).toBeVisible();
  await button("List").click();
});

it("archives just the filtered completed tasks, distinguishes project IDs and restores history", async () => {
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  const other = ProjectId.make("second");
  const id = "37f6fbde-bc94-4804-a037-c72afb647f06";
  const active = "37f6fbde-bc94-4804-a037-c72afb647f07";
  const raw = "Please fix the workflow and verify the migration";
  const short = "Verify migration";
  const archived = new Set<ProjectId>();
  let conflicted: ProjectId | null = null;
  const writes: unknown[] = [];
  using _list = answerRpc(WS_METHODS.projectsTaskList, ({ projectId }: { projectId: ProjectId }) =>
    Effect.succeed([
      {
        id,
        title: raw,
        displayTitle: short,
        revision: `v1:${projectId}`,
        done: true,
        priority: "normal",
        plan: null,
        blocked: false,
        task: archived.has(projectId) ? { archivedAt: "2026-01-01T00:00:00Z" } : {},
      },
      {
        id: active,
        title: "Running delivery",
        done: false,
        priority: "normal",
        plan: null,
        blocked: false,
        task: {},
      },
    ]),
  );
  using _write = answerRpc(
    WS_METHODS.projectsKnowledgeWrite,
    (input: { projectId: ProjectId; change: KnowledgeChange }) => {
      writes.push(input);
      if (input.projectId === conflicted)
        return Effect.fail(new KnowledgeError({ message: "Project changed." }));
      if (input.change.type === "archiveCompleted") archived.add(input.projectId);
      if (
        input.change.type === "task" &&
        input.change.action === "archive" &&
        !input.change.archived
      )
        archived.delete(input.projectId);
      return Effect.succeed({
        revision: "v2",
        entries: [],
        pins: [],
        toolsEnabled: true,
        memoryEnabled: false,
        repositoryEnabled: false,
      });
    },
  );
  await using app = await openWorkflowApp({
    route: `/tasks?env=${ENVIRONMENT_ID}`,
    projects: [
      { id: PROJECT_ID, title: "First", workspaceRoot: "/first" },
      { id: other, title: "Second", workspaceRoot: "/second" },
    ],
  });
  const main = app.screen.getByRole("main");
  const search = main.getByRole("searchbox", { name: "Search tasks" });
  await main.getByRole("button", { name: "Filters and view", exact: true }).click();
  await main.getByRole("button", { name: /Recently finished/ }).click();
  const clear = main.getByRole("button", { name: /Archive completed/ });
  await expect.element(clear).toHaveTextContent("Archive completed (2)");
  await expect.element(main.getByRole("button", { name: /Verify migration First/ })).toBeVisible();
  expect(main.getByText(raw).query()).toBeNull();
  await search.fill("Please fix");
  await expect.element(clear).toHaveTextContent("Archive completed (2)");
  await search.fill("Verify migration");
  await expect.element(clear).toHaveTextContent("Archive completed (2)");
  await search.fill("Second");
  await expect.element(clear).toHaveTextContent("Archive completed (1)");
  await clear.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  expect(writes).toHaveLength(0);
  await clear.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
  await expect.element(clear).not.toBeInTheDocument();
  expect(writes).toEqual([
    { projectId: other, revision: `v1:${other}`, change: { type: "archiveCompleted", ids: [id] } },
  ]);
  await expect.element(main.getByText("Running delivery")).toBeVisible();
  await search.fill("");
  await expect.element(main.getByRole("button", { name: /Verify migration First/ })).toBeVisible();
  const filter = main.getByRole("combobox", { name: "Filter tasks" });
  await filter.selectOptions("archived");
  await expect.element(main.getByRole("button", { name: /Verify migration Second/ })).toBeVisible();
  await main.getByRole("button", { name: `Unarchive ${short}` }).click();
  await expect.element(main.getByText("No matching tasks")).toBeVisible();
  expect(writes[1]).toMatchObject({
    projectId: other,
    change: { type: "task", action: "archive", id, archived: false },
  });
  await filter.selectOptions("all");
  await expect.element(clear).toHaveTextContent("Archive completed (2)");
  conflicted = other;
  await main.getByRole("button", { name: "Board", exact: true }).click();
  await clear.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
  await expect.element(main.getByRole("alert")).toHaveTextContent("Could not update task. Second");
  await expect.element(clear).toHaveTextContent("Archive completed (1)");
  await expect.element(main.getByRole("button", { name: /Verify migration Second/ })).toBeVisible();
  await expect
    .element(main.getByRole("button", { name: /Verify migration First/ }))
    .not.toBeInTheDocument();
  expect(writes.slice(2)).toEqual([
    {
      projectId: PROJECT_ID,
      revision: `v1:${PROJECT_ID}`,
      change: { type: "archiveCompleted", ids: [id] },
    },
    { projectId: other, revision: `v1:${other}`, change: { type: "archiveCompleted", ids: [id] } },
  ]);
  await main.getByRole("button", { name: "List", exact: true }).click();
});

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
