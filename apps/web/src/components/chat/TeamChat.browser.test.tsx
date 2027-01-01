import {
  WS_METHODS,
  TASK_TEAM_WORKFLOW,
  type KnowledgeSnapshot,
  type KnowledgeWriteInput,
  type WorkflowRun,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { CODEX_PROVIDER, dispatchedCommands } from "../../../test/fakeEnvironment";
import {
  answerRpc,
  ENVIRONMENT_ID,
  openWorkflowApp,
  PROJECT_ID,
  threadWithHistory,
} from "../../../test/workflowApp";
import { setLanguagePreference } from "~/i18n";

function english() {
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

const roleId = "e956b6e6-33a2-476b-9956-5de8e4418d0a";
const taskId = "7ae88eca-fb84-438c-9f56-50739a06fea8";
const at = "2026-01-01T00:00:00Z";
const data: KnowledgeSnapshot = {
  revision: "a",
  taskRoles: [
    {
      id: roleId,
      name: "Reviewer",
      instructions: "",
      model: null,
      runtimeMode: "approval-required",
      worktree: false,
      concurrency: 1,
      budget: null,
      skills: [],
      shortcuts: [],
    },
  ],
  teams: [
    {
      id: "4ac97f7f-175d-4d25-9e3f-8d853783ad05",
      name: "Review team",
      isDefault: true,
      description: "Check patches",
      leadId: null,
      members: [{ roleId, assignment: "", required: true }],
      strategy: "sequence",
      parallelism: 1,
      maxSteps: 2,
      nativeParallel: false,
    },
  ],
  entries: [
    {
      id: taskId,
      title: "Fix a typo",
      body: "",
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
  pins: [],
  memoryEnabled: false,
  repositoryEnabled: false,
  toolsEnabled: true,
};

const button = (name: string) => page.getByRole("button", { name, exact: true });
const route = (id: string) => `/${ENVIRONMENT_ID}/${id}`;

it("prepares one reply directly, retains edits per reply, and can omit context from storage", async () => {
  using _locale = english();
  const id = "handoff-restore";
  const writes: KnowledgeWriteInput[] = [];
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, (payload: KnowledgeWriteInput) => {
    writes.push(payload);
    return Effect.succeed(data);
  });
  await using _app = await openWorkflowApp({
    route: route(id),
    threads: [threadWithHistory(id, 2)],
    providers: [CODEX_PROVIDER],
  });
  const transfer = button("Send to a team or member");
  await transfer.last().click();
  await expect.element(button("Create and dispatch")).toBeEnabled();
  const prompt = page.getByRole("textbox", { name: "Task message" });
  await prompt.fill("Review this only");
  await page.getByRole("checkbox", { name: /Save reference/ }).click();
  const receiver = page.getByRole("combobox", { name: "Send to" });
  await receiver.selectOptions(`member:${roleId}`);
  await expect.element(prompt).not.toHaveValue("Review this only");
  await prompt.fill("Private role draft");
  await receiver.selectOptions(`team:${data.teams![0]!.id}`);
  await expect.element(prompt).toHaveValue("Review this only");
  await button("Cancel").click();
  await transfer.first().click();
  await expect.element(prompt).not.toHaveValue("Review this only");
  await button("Cancel").click();
  await transfer.last().click();
  await expect.element(prompt).toHaveValue("Review this only");
  expect(writes).toHaveLength(0);
  await button("Create and dispatch").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]?.change).toMatchObject({ type: "create", fields: { body: "Review this only" } });
  expect(writes[0]?.change).not.toHaveProperty("fields.source");
});
const delivery: WorkflowRun = {
  runId: "delivery",
  workflow: TASK_TEAM_WORKFLOW,
  title: "Review",
  version: 1,
  startedAt: at,
  updatedAt: at,
  endedAt: at,
  status: "completed",
  pauses: 0,
  detail: null,
  result: "OK",
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
};

it("keeps real reports without pinning cancelled, archived or empty team runs", async () => {
  using _locale = english();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  const id = "team-reports";
  const runs: WorkflowRun[] = [
    { ...delivery, runId: "archive", title: "Archived report", archived: true },
    { ...delivery, runId: "cancel-1", title: "Same name", status: "cancelled", result: null },
    { ...delivery, runId: "cancel-2", title: "Same name", status: "cancelled", result: null },
    { ...delivery, runId: "empty", title: "No result", result: "   " },
    { ...delivery, runId: "stale", title: "Old active snapshot", status: "running", endedAt: null },
    { ...delivery, runId: "review", title: "Verified mobile", result: "Mobile proof" },
  ];
  const requests: string[] = [];
  await using app = await openWorkflowApp({
    route: route(id),
    threads: [threadWithHistory("other-chat", 1), threadWithHistory(id, 2)],
    width: 390,
    height: 844,
    snapshot: {
      workflows: [],
      runs: [{ ...delivery, runId: "stale", status: "cancelled", result: null }],
      questions: [],
    },
    studio: (input) => (input.action === "thread" && input.threadId === id ? { runs } : {}),
    detail: (runId) => {
      requests.push(runId);
      return {
        run: { ...delivery, runId, title: "Verified mobile", result: "Mobile proof" },
        steps: [],
        references: [],
      };
    },
  });
  const report = page.getByText("Verified mobile", { exact: true });
  await expect.element(report).toBeVisible();
  expect(document.querySelectorAll("[data-team-timeline] article")).toHaveLength(1);
  expect(document.querySelector("[data-team-timeline] article")?.textContent).toContain("Finished");
  expect(document.body.innerText).not.toContain("Same name");
  expect(document.body.innerText).not.toContain("Old active snapshot");
  expect(requests).toEqual([]);
  await button("Complete report").click();
  await expect.element(page.getByRole("dialog")).toMatchTextContent(/Mobile proof/);
  expect(requests).toEqual(["review"]);
  await button("Close").click();
  await app.router.navigate({ to: route("other-chat") });
  await expect.element(page.getByText(/Answer 0 for other-chat/)).toBeVisible();
  await expect.element(report).not.toBeInTheDocument();
});

it("keeps concurrent runs reachable on mobile without resurfacing archived tasks", async () => {
  using _locale = english();
  const id = "concurrent-teams";
  const archived = { ...delivery, runId: "hidden", title: "Older task" };
  const snapshot: KnowledgeSnapshot = {
    ...data,
    entries: [
      {
        ...data.entries[0]!,
        task: { archivedAt: at, runs: [{ id: archived.runId, title: archived.title, at }] },
      },
    ],
  };
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(snapshot));
  const runs = Array.from({ length: 8 }, (_, i): WorkflowRun => ({
    ...delivery,
    runId: `active-${i}`,
    title: `Active team ${i}`,
    status: "running",
    result: null,
    endedAt: null,
  }));
  await using _app = await openWorkflowApp({
    route: route(id),
    threads: [threadWithHistory(id, 2)],
    width: 390,
    height: 844,
    snapshot: { workflows: [], runs, questions: [] },
    studio: (input) => (input.action === "thread" ? { runs: [...runs, archived, delivery] } : {}),
  });
  await expect.element(button("Complete report")).toBeVisible();
  const area = page.getByRole("region", { name: "Workflow runs in this chat" });
  const last = area.getByRole("link", { name: /Active team 7/ });
  expect(area.getByRole("link").elements()).toHaveLength(8);
  expect(area.element().getBoundingClientRect().height).toBeLessThan(window.innerHeight / 4);
  last.element().scrollIntoView({ block: "nearest" });
  await expect.element(last).toBeVisible();
  expect(last.element().getAttribute("href")).toContain("run=active-7");
  expect(document.querySelectorAll("[data-team-timeline] article")).toHaveLength(1);
  expect(page.getByRole("link", { name: "Open task" }).query()).toBeNull();
});

it("offers saved teams and members on a bare @ and preserves prose around the selection", async () => {
  using _locale = english();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _files = answerRpc(WS_METHODS.projectsSearchEntries, () =>
    Effect.succeed({ entries: [{ path: "docs/README.md", kind: "file" }], truncated: false }),
  );
  const id = "mention-picker";
  await using _app = await openWorkflowApp({
    route: route(id),
    threads: [threadWithHistory(id, 1)],
    providers: [CODEX_PROVIDER],
    width: 390,
    height: 844,
  });
  const editor = page.getByRole("textbox", { name: `Message Thread ${id}` });
  await editor.click();
  await userEvent.keyboard("@");
  await expect.element(page.getByText("@Review team", { exact: true })).toBeVisible();
  await expect.element(page.getByText("@Reviewer", { exact: true })).toBeVisible();
  await expect.element(page.getByText("README.md", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Backspace}Check this @");
  await page.getByText("@Review team", { exact: true }).click();
  await expect
    .element(page.getByRole("combobox", { name: "Send to" }))
    .toHaveValue(`team:${data.teams![0]!.id}`);
  await expect
    .element(page.getByRole("textbox", { name: "Task message" }))
    .toHaveValue("Check this");
  await button("Cancel").click();
  await expect.element(editor).toHaveTextContent("Check this @");
  expect(dispatchedCommands()).not.toContainEqual(
    expect.objectContaining({ type: "message.dispatch" }),
  );
});

it("requires a choice for same-named teams, and never sends a streaming reply", async () => {
  using _locale = english();
  const id = "handoff-choice";
  const thread = threadWithHistory(id, 2);
  const sameName = { ...data.teams![0]!, id: "6a387c54-43ba-414a-bd35-6c18af8ab46c" };
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () =>
    Effect.succeed({ ...data, globalTeams: [sameName] }),
  );
  await using _app = await openWorkflowApp({
    route: route(id),
    threads: [
      {
        ...thread,
        items: thread.items.map((item, index) =>
          item.type === "assistant_message" && index === 3 ? { ...item, streaming: true } : item,
        ),
      },
    ],
    providers: [CODEX_PROVIDER],
  });
  const editor = page.getByRole("textbox", { name: `Message Thread ${id}` });
  await editor.click();
  await userEvent.keyboard("Hand the previous plan to the Review team{Enter}");
  const receiver = page.getByRole("combobox", { name: "Send to" });
  await expect.element(receiver).toHaveValue("");
  await expect.element(page.getByText(/No unique match/)).toBeVisible();
  await receiver.selectOptions(`team:${sameName.id}`);
  await expect.element(page.getByText(/No completed reply/)).toBeVisible();
  await expect.element(button("Create and dispatch")).toBeDisabled();
  expect(
    page.getByRole("textbox", { name: "Selected history (reference only)" }).query(),
  ).toBeNull();
});

it("keeps natural handoffs in preview in a plan-mode conversation", async () => {
  using _locale = english();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  const id = "handoff-plan-mode";
  await using _app = await openWorkflowApp({
    route: route(id),
    threads: [{ ...threadWithHistory(id, 1), interactionMode: "plan" }],
    providers: [CODEX_PROVIDER],
  });
  await page.getByRole("textbox", { name: `Message Thread ${id}` }).click();
  await userEvent.keyboard("让团队修复登录页{Enter}");
  await expect.element(page.getByText("Leave plan mode before dispatching.")).toBeVisible();
  await expect.element(button("Create and dispatch")).toBeDisabled();
  expect(dispatchedCommands()).not.toContainEqual(
    expect.objectContaining({ type: "message.dispatch" }),
  );
});

it("previews the last answer for a natural handoff, then sends only the edited context to the named team", async () => {
  using _locale = english();
  const id = "proposal-handoff";
  const thread = threadWithHistory(id, 2);
  const named = {
    ...data.teams![0]!,
    id: "d312cc4a-9fc4-4fb0-8d6f-b457e560ced1",
    name: "研发团队",
    isDefault: false,
  };
  let snapshot: KnowledgeSnapshot = { ...data, globalTeams: [named] };
  const writes: KnowledgeWriteInput[] = [];
  const starts: WorkflowStudioInput[] = [];
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(snapshot));
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, (input: KnowledgeWriteInput) => {
    writes.push(input);
    const { change } = input;
    if (change.type === "create" && change.requestId) {
      snapshot = {
        ...snapshot,
        revision: "saved",
        entries: [
          {
            ...data.entries[0]!,
            title: change.fields.title,
            body: change.fields.body ?? "",
            threadId: thread.id,
            task: { requestId: change.requestId, ownerTeamId: named.id },
          },
        ],
      };
    }
    return Effect.succeed(snapshot);
  });
  await using _app = await openWorkflowApp({
    route: route(id),
    threads: [thread],
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action === "thread")
        return { runs: snapshot.revision === "linked" ? [delivery] : [] };
      if (input.action !== "taskTeam") return {};
      starts.push(input);
      snapshot = {
        ...snapshot,
        revision: "linked",
        entries: snapshot.entries.map((entry) => ({
          ...entry,
          task: {
            ...entry.task,
            runs: [{ id: "delivery", title: entry.title, at, dispatchKey: input.key }],
          },
        })),
      };
      return { runId: "delivery" };
    },
  });
  const editor = page.getByRole("textbox", { name: `Message Thread ${id}` });
  const request = "把刚才讨论的方案交给研发团队执行";
  await editor.click();
  await userEvent.keyboard(`${request}{Enter}`);
  const receiver = page.getByRole("combobox", { name: "Send to" });
  await expect.element(receiver).toHaveValue(`team:${named.id}`);
  const history = page.getByRole("textbox", { name: "Selected history (reference only)" });
  const quoted = history.element();
  if (!(quoted instanceof HTMLTextAreaElement)) throw new Error("Missing context preview");
  expect(quoted.value).toContain(`Answer 1 for ${id}.`);
  expect(quoted.value).not.toContain("Answer 0");
  await button("Cancel").click();
  await expect.element(editor).toHaveTextContent(request);
  await editor.click();
  await userEvent.keyboard("{Enter}");
  await expect.element(history).toBeVisible();
  await page.viewport(390, 844);
  await history.fill("Only the approved plan");
  expect(writes).toHaveLength(0);
  expect(starts).toHaveLength(0);
  expect(dispatchedCommands()).not.toContainEqual(
    expect.objectContaining({ type: "message.dispatch" }),
  );
  await button("Create and dispatch").click();
  await expect.poll(() => starts.length).toBe(1);
  expect(writes).toMatchObject([
    {
      change: {
        type: "create",
        ownerTeamId: named.id,
        fields: { source: { threadId: id, messageId: `${id}-assistant-1` } },
      },
    },
  ]);
  expect(starts).toMatchObject([
    {
      action: "taskTeam",
      threadId: id,
      team: {
        taskId,
        team: { id: named.id },
        brief: expect.stringContaining("Only the approved plan"),
      },
    },
  ]);
  expect(JSON.stringify(starts)).not.toContain("Answer 1");
  const link = page.getByRole("link", { name: "Open task" });
  await expect.element(link).toBeVisible();
  expect(link.element().getAttribute("href")).toContain(`task=${taskId}`);
  expect(link.element().getAttribute("href")).toContain(`space=${named.id}`);
});

it.each([false, true])(
  "retries one owned delivery with its source (already started: %s)",
  async (started) => {
    using _locale = english();
    const threadId = "team-delivery";
    const thread = threadWithHistory(threadId, 1);
    const ownerTeamId = data.teams![0]!.id;
    const id = "9726ad37-20cf-467c-b1e2-54043ff186e6";
    const run = delivery;
    const writes: KnowledgeWriteInput[] = [];
    const launches: WorkflowStudioInput[] = [];
    let snapshot = data;
    using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(snapshot));
    using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, (input: KnowledgeWriteInput) => {
      writes.push(input);
      const change = input.change;
      if (change.type === "create" && change.requestId) {
        snapshot = {
          ...data,
          revision: "created",
          entries: [
            {
              ...data.entries[0]!,
              id,
              title: change.fields.title,
              body: change.fields.body ?? "",
              source: change.fields.source ?? null,
              threadId: thread.id,
              task: { requestId: change.requestId, ownerTeamId, acceptance: "user" },
            },
          ],
        };
      }
      return Effect.succeed(snapshot);
    });
    await using _app = await openWorkflowApp({
      route: route(threadId),
      threads: [thread],
      providers: [CODEX_PROVIDER],
      width: 390,
      height: 844,
      studio: (input) => {
        if (input.action === "thread") return { runs: snapshot.revision === "linked" ? [run] : [] };
        if (input.action !== "taskTeam") return {};
        launches.push(input);
        if (!started && launches.length === 1) throw new Error("Lost response");
        const entry = snapshot.entries[0]!;
        snapshot = {
          ...snapshot,
          revision: "linked",
          entries: [
            {
              ...entry,
              task: {
                ...entry.task,
                submittedAt: at,
                runs: [{ id: run.runId, title: run.title, at, dispatchKey: input.key }],
              },
            },
          ],
        };
        if (started) throw new Error("Lost response");
        return { runId: run.runId };
      },
    });
    await expect
      .element(page.getByRole("button", { name: "Team", exact: true }).last())
      .toBeVisible();
    await button("Send to a team or member").last().click();
    await page.getByRole("textbox", { name: "Task message" }).fill("Review");
    await page
      .getByRole("textbox", { name: "Selected history (reference only)" })
      .fill("Selected part");
    await expect
      .element(page.getByRole("checkbox", { name: "Require my acceptance" }))
      .toBeChecked();
    await button("Create and dispatch").click();
    await expect.element(page.getByText(/Lost response/)).toBeVisible();
    await button("Retry launch").click();
    await expect.element(page.getByText("Awaiting acceptance", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Review this submission and accept or return it."))
      .toBeVisible();
    await expect.element(page.getByText("Selected part", { exact: true })).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.change).toMatchObject({
      type: "create",
      ownerTeamId,
      requireAcceptance: true,
      fields: {
        kind: "todo",
        title: "Review",
        body: "Review\n\nSelected history (reference only)\nSelected part",
        threadId,
        source: { threadId, messageId: `${threadId}-assistant-0` },
      },
    });
    expect(launches).toHaveLength(started ? 1 : 2);
    if (!started) expect(launches[0]).toEqual(launches[1]);
    expect(launches[0]).toMatchObject({
      action: "taskTeam",
      threadId,
      revision: "created",
      team: { taskId: id },
    });
    const link = page.getByRole("link", { name: "Open task" }).element();
    expect(link.closest("[data-team-timeline]")).not.toBeNull();
    expect(
      link
        .closest("[data-timeline-root]")
        ?.querySelector("[data-message-id]")
        ?.getAttribute("data-message-id"),
    ).toBe(`${threadId}-assistant-0`);
    expect(link.getAttribute("href")).toContain(`task=${id}`);
    expect(link.getAttribute("href")).toContain(`space=${ownerTeamId}`);
    expect(document.querySelector("[data-slot=workflow-chat-runs]")).toBeNull();
    const card = link.closest("article")!;
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    await expect
      .poll(() => {
        const { left, top, width, height } = link.getBoundingClientRect();
        return link.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      })
      .toBe(true);
  },
);

it("offers a consultation without creating a task or sharing unselected history", async () => {
  using _locale = english();
  const threadId = "team-consult";
  const launches: WorkflowStudioInput[] = [];
  const writes: unknown[] = [];
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, (input: unknown) => {
    writes.push(input);
    return Effect.succeed(data);
  });
  await using _app = await openWorkflowApp({
    route: route(threadId),
    threads: [threadWithHistory(threadId, 1)],
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action === "chatTeam" || input.action === "taskTeam") launches.push(input);
      return { runId: "consult" };
    },
  });
  await page.getByRole("textbox", { name: `Message Thread ${threadId}` }).click();
  await userEvent.keyboard("Advice only");
  await page.getByRole("button", { name: "Team", exact: true }).last().click();
  const mode = page.getByRole("combobox", { name: "Link task" });
  await expect.element(mode).toHaveValue("new");
  await mode.selectOptions("");
  await button("Consult").click();
  await expect.poll(() => launches.length).toBe(1);
  expect(writes).toEqual([]);
  expect(launches[0]).toMatchObject({
    action: "chatTeam",
    threadId,
    team: { brief: "Advice only" },
  });
});

it("turns a temporary team report into a task without dispatching again or copying internal markers", async () => {
  using _locale = english();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  const writes: unknown[] = [];
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, (payload: unknown) => {
    writes.push(payload);
    return Effect.succeed(data);
  });
  const threadId = "team-report";
  const run: WorkflowRun = {
    runId: "report",
    title: "Review patch",
    workflow: TASK_TEAM_WORKFLOW,
    version: 1,
    startedAt: at,
    updatedAt: at,
    endedAt: at,
    status: "completed",
    pauses: 0,
    detail: null,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    result: 'All checks passed.\nCOX_TEAM_RESULT:{"accepted":true}',
  };
  const temporary = "fa0589b5-9713-40cb-a13d-563eaf80e910";
  const calls: string[] = [];
  await using _app = await openWorkflowApp({
    threads: [threadWithHistory(threadId, 1)],
    route: route(threadId),
    snapshot: { workflows: [], runs: [run], questions: [] },
    detail: () => ({ run, steps: [], references: [] }),
    studio: (input) => {
      calls.push(input.action);
      if (input.action === "thread") return { runs: [run] };
      if (input.action === "inspect")
        return {
          inspection: {
            threadId,
            origin: "manual",
            logs: [],
            input: {
              projectId: PROJECT_ID,
              taskId: temporary,
              title: run.title,
              brief: "Review only",
              mode: "sequence",
              lead: null,
              participants: [
                {
                  id: roleId,
                  name: "Reviewer",
                  role: "Review",
                  assignment: "Review only",
                  skills: [],
                  worktree: false,
                  concurrency: 1,
                  model: { instanceId: "codex", model: "test" },
                  runtimeMode: "approval-required",
                },
              ],
            },
          },
        };
      return {};
    },
  });
  await button("Complete report").click();
  const dialog = page.getByRole("dialog", { name: "Workflow report: Review patch" });
  await expect.element(dialog).toMatchTextContent(/All checks passed/u);
  expect(dialog.element().textContent).not.toContain("COX_TEAM_RESULT");
  await button("Convert to task").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    change: {
      type: "create",
      fields: { kind: "todo", title: run.title, body: "Review only", threadId },
      fromTeamRun: { taskId: temporary, runId: "report" },
    },
  });
  expect(calls.filter((a) => a === "chatTeam" || a === "taskTeam")).toEqual([]);
});

it("routes a member mention through confirmation, retaining the draft after a rejected launch", async () => {
  using _locale = english();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  const threadId = "member-chat";
  const calls: WorkflowStudioInput[] = [];
  let queries = 0;
  await using _app = await openWorkflowApp({
    route: route(threadId),
    threads: [threadWithHistory(threadId, 1)],
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action === "thread") queries++;
      if (input.action !== "chatTeam") return {};
      calls.push(input);
      if (calls.length === 1) throw new Error("Role exceeds chat permissions");
      return { runId: "run-a" };
    },
  });
  const editor = page.getByRole("textbox", { name: `Message Thread ${threadId}`, exact: true });
  await editor.click();
  const original = editor.element();
  await userEvent.keyboard("@member Review this patch{Enter}");
  await expect.element(button("Dispatch")).toBeEnabled();
  expect(calls).toHaveLength(0);
  await button("Dispatch").click();
  await expect.element(page.getByText(/Role exceeds chat permissions/)).toBeVisible();
  expect(original.textContent).toContain("Review this patch");
  await button("Dispatch").click();
  await expect.poll(() => queries).toBeGreaterThan(1);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[0]).toMatchObject({
    action: "chatTeam",
    threadId,
    team: {
      projectId: PROJECT_ID,
      mode: "sequence",
      lead: null,
      participants: [{ id: roleId }],
      brief: "Review this patch",
    },
  });
  expect(calls[0]).not.toHaveProperty("team.team");
  expect(calls[0]).not.toHaveProperty("team.recipe");
  expect(calls[0]).not.toHaveProperty("team.maxSteps");
  await expect.element(editor).not.toHaveTextContent("Review this patch");
  expect(dispatchedCommands()).not.toContainEqual(
    expect.objectContaining({ type: "message.dispatch" }),
  );
});

it("requires a scope for a coordinator even when the draft already links a task", async () => {
  using _locale = english();
  const thread = threadWithHistory("task-draft", 1);
  const snapshot: KnowledgeSnapshot = {
    ...data,
    taskRoles: [{ ...data.taskRoles![0]!, specialty: "orchestrator" }],
    entries: [{ ...data.entries[0]!, body: "Check the mobile\u200B view as well" }],
  };
  const calls: WorkflowStudioInput[] = [];
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(snapshot));
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, () => Effect.succeed(snapshot));
  await using _app = await openWorkflowApp({
    route: route(thread.id),
    threads: [thread],
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action !== "taskTeam") return {};
      calls.push(input);
      return { runId: "scoped" };
    },
  });
  const { scopeThreadRef } = await import("@t3tools/client-runtime/environment");
  const { useComposerDraftStore } = await import("~/composerDraftStore");
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  useComposerDraftStore.getState().setPrompt(ref, "Check both widths", {
    threadId: thread.id,
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    taskId,
    entries: [],
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message Thread ${thread.id}` }))
    .toHaveTextContent("Check both widths");
  await button("Team").last().click();
  await page.getByRole("combobox", { name: "Send to" }).selectOptions(`member:${roleId}`);
  await expect.element(page.getByRole("combobox", { name: "Link task" })).toHaveValue(taskId);
  const scope = page.getByRole("combobox", { name: "Responsibility" });
  await expect.element(scope).toHaveValue("");
  await expect.element(button("Dispatch")).toBeDisabled();
  await scope.selectOptions("follow");
  await expect
    .element(page.getByText("Check the mobile view as well", { exact: true }))
    .toBeVisible();
  await button("Start follow-through").click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toMatchObject({
    action: "taskTeam",
    team: {
      taskId,
      brief: "Check the mobile view as well\n\nCheck both widths",
      followThrough: { maxTurns: 6 },
    },
  });
});

it("keeps consultation separate from a bounded member delivery to an existing task", async () => {
  using _locale = english();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, () => Effect.succeed(data));
  const threadId = "owned-chat";
  const calls: WorkflowStudioInput[] = [];
  await using _app = await openWorkflowApp({
    route: route(threadId),
    threads: [threadWithHistory(threadId, 1)],
    providers: [CODEX_PROVIDER],
    width: 390,
    height: 844,
    studio: (input) => {
      if (input.action !== "taskTeam" && input.action !== "chatTeam") return {};
      calls.push(input);
      return { runId: "owned" };
    },
  });
  await button("Send to a team or member").last().click();
  await page.getByRole("combobox", { name: "Send to" }).selectOptions(`member:${roleId}`);
  const destination = page.getByRole("combobox", { name: "Link task" });
  await expect.element(destination).toHaveValue("");
  const responsibility = page.getByRole("combobox", { name: "Responsibility" });
  expect(responsibility.query()).toBeNull();
  await destination.selectOptions(taskId);
  await responsibility.selectOptions("follow");
  await page.getByRole("combobox", { name: "Maximum turns" }).selectOptions("4");
  await destination.selectOptions("");
  expect(responsibility.query()).toBeNull();
  await destination.selectOptions(taskId);
  await expect.element(responsibility).toHaveValue("once");
  await responsibility.selectOptions("follow");
  expect(calls).toHaveLength(0);
  await button("Start follow-through").click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toMatchObject({
    action: "taskTeam",
    threadId,
    team: {
      taskId,
      followThrough: { maxTurns: 6 },
      participants: [{ id: roleId, runtimeMode: "approval-required" }],
    },
  });
});

it("transfers only one selected answer and links the team run without restarting it", async () => {
  using _locale = english();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  const writes: unknown[] = [];
  using _write = answerRpc(WS_METHODS.projectsKnowledgeWrite, (input: unknown) => {
    writes.push(input);
    return Effect.succeed(data);
  });
  const threadId = "team-chat";
  const calls: WorkflowStudioInput[] = [];
  await using _app = await openWorkflowApp({
    route: route(threadId),
    threads: [threadWithHistory(threadId, 1)],
    providers: [CODEX_PROVIDER],
    width: 390,
    height: 844,
    studio: (input) => {
      if (input.action !== "taskTeam") return {};
      calls.push(input);
      return { runId: "run-b" };
    },
  });
  await button("Send to a team or member").last().click();
  const context = page.getByRole("textbox", { name: "Selected history (reference only)" });
  await expect.element(context).toBeVisible();
  expect((context.element() as HTMLTextAreaElement).value).toContain(`Answer 0 for ${threadId}.`);
  await context.fill(`Answer 0 for ${threadId}.`);
  await page.getByRole("textbox", { name: "Task message" }).fill("Verify this");
  await page.getByRole("combobox", { name: "Link task" }).selectOptions(taskId);
  await expect
    .element(page.getByText(/Actions requiring extra approval are skipped/))
    .toBeVisible();
  await button("Dispatch").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    action: "taskTeam",
    threadId,
    team: {
      taskId,
      team: { name: "Review team" },
      participants: [{ id: roleId, runtimeMode: "approval-required" }],
      brief: `Verify this\n\nSelected history (reference only)\nAnswer 0 for ${threadId}.`,
    },
  });
});

it("opens a named role only on deliberate menu selection and leaves ordinary chat usable", async () => {
  using _locale = english();
  using _read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  const threadId = "named-chat";
  const calls: WorkflowStudioInput[] = [];
  await using _app = await openWorkflowApp({
    route: route(threadId),
    threads: [threadWithHistory(threadId, 1)],
    providers: [CODEX_PROVIDER],
    studio: (input) => {
      if (input.action === "chatTeam" || input.action === "taskTeam") calls.push(input);
      return {};
    },
  });
  const editor = page.getByRole("textbox", { name: `Message Thread ${threadId}` });
  await editor.click();
  await userEvent.keyboard("@Review");
  await page.getByText("@Reviewer", { exact: true }).click();
  await expect
    .element(page.getByRole("combobox", { name: "Send to" }))
    .toHaveValue(`member:${roleId}`);
  await button("Cancel").click();
  await editor.click();
  await userEvent.keyboard("{Control>}a{/Control}Review @Reviewer later{Enter}");
  await expect
    .poll(dispatchedCommands)
    .toContainEqual(
      expect.objectContaining({ type: "message.dispatch", text: "Review @Reviewer later" }),
    );
  expect(calls).toEqual([]);
});
