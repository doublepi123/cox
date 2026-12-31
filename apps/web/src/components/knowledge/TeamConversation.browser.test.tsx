import {
  TASK_TEAM_WORKFLOW,
  WS_METHODS,
  type KnowledgeChange,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
  type TeamProfile,
  type WorkflowStudioInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { answerRpc, openWorkflowApp, PROJECT_ID } from "../../../test/workflowApp";
import { setLanguagePreference } from "~/i18n";

const roleId = "e956b6e6-33a2-476b-9956-5de8e4418d0a";
const team: TeamProfile = {
  id: "4ac97f7f-175d-4d25-9e3f-8d853783ad05",
  name: "Review team",
  description: "",
  members: [{ roleId, assignment: "", required: true }],
  leadId: null,
  strategy: "sequence",
  maxSteps: 2,
  parallelism: 1,
  nativeParallel: false,
  isDefault: true,
};
const at = "2026-02-01T03:04:05.000Z";

function setup(withLeader = false) {
  setLanguagePreference("en");
  const leadId = "44444444-4444-4444-8444-444444444444";
  const profile = withLeader
    ? { ...team, leadId, maxSteps: 8, strategy: "adaptive" as const }
    : team;
  let data: KnowledgeSnapshot = {
    revision: "0",
    entries: [],
    teams: [profile],
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: false,
    toolsEnabled: true,
    taskRoles: [
      ...(withLeader
        ? [
            {
              id: leadId,
              name: "Lead",
              model: null,
              instructions: "Plan",
              skills: [],
              shortcuts: [],
              worktree: false,
              runtimeMode: "full-access" as const,
              concurrency: 1,
              budget: null,
            },
          ]
        : []),
      {
        id: roleId,
        name: "Reviewer",
        model: null,
        instructions: "Review",
        skills: [],
        shortcuts: [],
        worktree: false,
        runtimeMode: "approval-required",
        concurrency: 1,
        budget: null,
      },
    ],
    teamMessages: [
      {
        kind: "consult",
        teamId: team.id,
        id: "00a0f234-671a-42e0-9f86-4446f6a0b120",
        at,
        text: "Earlier request",
        runId: "report",
      },
      {
        kind: "note",
        teamId: "00a0f234-671a-42e0-9f86-4446f6a0b121",
        id: "00a0f234-671a-42e0-9f86-4446f6a0b122",
        at,
        text: "Other team",
      },
    ],
  };
  const changes: KnowledgeChange[] = [];
  const calls: Extract<WorkflowStudioInput, { action: "spaceTeam" | "taskTeam" }>[] = [];
  const read = answerRpc(WS_METHODS.projectsKnowledgeRead, () => Effect.succeed(data));
  const directory = answerRpc(WS_METHODS.projectsAgentDirectory, () =>
    Effect.succeed({
      revision: data.revision,
      local: data.taskRoles,
      globals: [],
      teams: [profile],
    }),
  );
  const write = answerRpc(
    WS_METHODS.projectsKnowledgeWrite,
    ({ change }: { change: KnowledgeChange }) => {
      changes.push(change);
      if (change.type === "create") {
        const entry: KnowledgeEntry = {
          id: `fea87234-671a-42e0-9f86-${String(changes.length).padStart(12, "0")}`,
          body: "",
          category: "",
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
          done: false,
          ...change.fields,
          ...(change.ownerTeamId && change.requestId
            ? { task: { ownerTeamId: change.ownerTeamId, requestId: change.requestId } }
            : {}),
        };
        data = { ...data, entries: [...data.entries, entry] };
      }
      if (change.type === "teamMessage") {
        data = { ...data, teamMessages: [...(data.teamMessages ?? []), { ...change.message, at }] };
      }
      data = { ...data, revision: String(changes.length) };
      return Effect.succeed(data);
    },
  );
  return {
    changes,
    calls,
    open: () =>
      openWorkflowApp({
        route: `/tasks?project=${PROJECT_ID}&space=${team.id}&tab=chat`,
        width: 390,
        height: 844,
        detail: (runId) => ({
          steps: [],
          references: [],
          run: {
            runId,
            title: "Review",
            workflow: TASK_TEAM_WORKFLOW,
            version: 1,
            startedAt: at,
            updatedAt: at,
            endedAt: at,
            status: withLeader ? "stopped" : "completed",
            ...(withLeader ? { tags: ["team-handoff"] } : {}),
            pauses: 0,
            detail: null,
            retired: false,
            resumesAt: null,
            parentRunId: null,
            parentStep: null,
            result: "Real evidence\nCOX_TEAM_RESULT:{}",
          },
        }),
        studio: (input) => {
          if (input.action === "catalog")
            return {
              entries: ["upstream-port", "inspect"].map((name) => ({
                name,
                projectId: PROJECT_ID,
                version: 14,
                file: `${name}.mjs`,
                fingerprint: "trusted",
                description: "Check the project.",
                phases: [],
                triggers: [],
                enabled: false,
                schema:
                  name === "inspect"
                    ? {
                        type: "object",
                        properties: { brief: { type: "string" }, target: { type: "string" } },
                        required: ["brief", "target"],
                      }
                    : { type: "object", properties: { validateOnly: { type: "boolean" } } },
              })),
            };
          if (input.action !== "spaceTeam" && input.action !== "taskTeam") return {};
          calls.push(input);
          if (input.action === "taskTeam" && calls.length === 2)
            throw new Error("Interrupted launch");
          const runId = `delivery-${calls.length}`;
          if (input.action === "taskTeam") {
            data = {
              ...data,
              revision: `run-${calls.length}`,
              entries: data.entries.map((entry) =>
                entry.id === input.team.taskId
                  ? {
                      ...entry,
                      task: {
                        ...entry.task,
                        runs: [{ id: runId, dispatchKey: input.key, title: entry.title, at }],
                      },
                    }
                  : entry,
              ),
            };
          }
          return { runId };
        },
      }),
    [Symbol.dispose]() {
      directory[Symbol.dispose]();
      read[Symbol.dispose]();
      write[Symbol.dispose]();
      setLanguagePreference("system");
    },
  };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
const input = page.getByRole("textbox", { name: "Message team" });

it("restores the task form and file selection separately from the conversation draft", async () => {
  using state = setup();
  await using app = await state.open();
  await input.fill("Still discussing");
  const search = { project: PROJECT_ID, space: team.id };
  await app.router.navigate({ to: "/tasks", search: { ...search, tab: "tasks" } });
  await expect.element(input).not.toBeInTheDocument();
  await button("Dispatch").click();
  const description = page.getByRole("textbox", { name: "Description" });
  await description.fill("Task draft");
  const picker = page
    .getByRole("dialog")
    .element()
    .querySelector<HTMLInputElement>("input[type=file]")!;
  await userEvent.upload(picker, new File(["report"], "report.txt"));
  await expect.element(button("Remove report.txt")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(description).not.toBeInTheDocument();
  await button("Dispatch").click();
  await expect.element(description).toHaveValue("Task draft");
  await expect.element(button("Remove report.txt")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(description).not.toBeInTheDocument();
  await app.router.navigate({ to: "/tasks", search: { ...search, tab: "chat" } });
  await expect.element(input).toHaveValue("Still discussing");
  await input.fill("");
  expect(state.changes).toEqual([]);
  expect(state.calls).toEqual([]);
});

it("opens the active draft from the toolbar and keeps preview edits without writing", async () => {
  using state = setup();
  await using _app = await state.open();
  await expect.element(input).toBeVisible();
  await button("Dispatch").click();
  expect(document.activeElement).toBe(input.element());
  await input.fill("帮我看看任务列表的样式，修复手机上按钮被遮挡的问题");
  await expect.element(button("Preview tasks")).toBeEnabled();
  await button("Dispatch").click();
  await expect.element(page.getByText("Review tasks (1)")).toBeVisible();
  await button("Back").click();
  const text = "先修复手机登录页遮挡，再补回归测试，然后给我验收";
  await input.fill(text);
  await button("Preview tasks").click();
  const title = page.getByRole("textbox", { name: "Task title 1" });
  await expect.element(title).toHaveValue("修复手机登录页遮挡");
  await title.fill("Mobile");
  await _app.router.navigate({
    to: "/tasks",
    search: { project: PROJECT_ID, space: team.id, tab: "tasks" },
  });
  await expect.element(title).not.toBeInTheDocument();
  await _app.router.navigate({
    to: "/tasks",
    search: { project: PROJECT_ID, space: team.id, tab: "chat" },
  });
  await expect.element(title).toHaveValue("Mobile");
  await button("Back").click();
  await expect.element(input).toHaveValue(text);
  await button("Preview tasks").click();
  await expect.element(title).toHaveValue("Mobile");
  await button("Split into 2").click();
  await expect
    .element(page.getByRole("textbox", { name: "Message 2", exact: true }))
    .toHaveValue("补回归测试\n给我验收");
  await expect.element(page.getByRole("textbox", { name: "Task title 3" })).not.toBeInTheDocument();
  await button("Merge into one").click();
  expect(state.calls).toEqual([]);
  expect(state.changes).toEqual([]);
  await button("Save without running").click();
  await expect.element(input).toHaveValue("");
  expect(state.changes).toHaveLength(1);
  expect(state.calls).toEqual([]);
});

it.each(["validate", "publish", "run"] as const)(
  "binds a single %s workflow to the reviewed task without launching it during preview",
  async (mode) => {
    using state = setup(true);
    await using _app = await state.open();
    await expect.element(page.getByText(/Run · Awaiting review/)).toBeVisible();
    await input.fill("Check the upstream changes");
    await button("Preview tasks").click();
    await button("Choose project workflow").click();
    const choice = page.getByRole("combobox", { name: "Project workflow" });
    await choice.selectOptions(mode === "run" ? "1" : "0");
    await expect.element(button("Confirm and start")).toBeDisabled();
    if (mode === "run") {
      await expect
        .element(page.getByRole("textbox", { name: /brief/i }))
        .toHaveValue("Check the upstream changes");
      await expect.element(button("Confirm inputs")).toBeDisabled();
      await page.getByRole("textbox", { name: /target/i }).fill("mobile");
      await button("Confirm inputs").click();
    } else if (mode === "publish") {
      await page.getByRole("checkbox", { name: /Authorize merge/ }).click();
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      await button("Confirm release authorization").click();
    } else await button("Validate only").click();
    expect(state.calls).toHaveLength(0);
    await button("Confirm and start").click();
    await expect.element(input).toBeVisible();
    expect(state.calls).toMatchObject([
      {
        action: "taskTeam",
        workflowStart: {
          name: mode === "run" ? "inspect" : "upstream-port",
          version: 14,
          fingerprint: "trusted",
          mode,
          input:
            mode === "run"
              ? { brief: "Check the upstream changes", target: "mobile" }
              : { validateOnly: mode === "validate" },
        },
      },
    ]);
  },
);

it("discards a release authorization when the task changes even if its title is restored", async () => {
  using state = setup(true);
  await using _app = await state.open();
  await input.fill("Port changes");
  await button("Preview tasks").click();
  await button("Choose project workflow").click();
  await page.getByRole("combobox", { name: "Project workflow" }).selectOptions("0");
  await page.getByRole("checkbox", { name: /Authorize merge/ }).click();
  await button("Confirm release authorization").click();
  const title = page.getByRole("textbox", { name: "Task title 1" });
  await title.fill("Inspect changes");
  await title.fill("Port changes");
  await expect.element(button("Choose project workflow")).toBeVisible();
  await button("Confirm and start").click();
  await expect.element(input).toBeVisible();
  expect(state.calls).toHaveLength(1);
  expect(state.calls[0]).not.toHaveProperty("workflowStart");
});

it("previews without writing, then retries only unfinished runs with stable dispatch keys", async () => {
  using state = setup();
  await using _app = await state.open();
  await input.fill("First task\nSecond task");
  await button("Preview tasks").click();
  await page.getByRole("textbox", { name: "Task title 1" }).fill("Edited");
  await page.getByRole("combobox", { name: "Priority 2" }).selectOptions("high");
  expect(state.changes).toEqual([]);
  expect(state.calls).toEqual([]);
  expect(
    page.getByRole("region", { name: "Team conversation" }).element().scrollWidth,
  ).toBeLessThanOrEqual(390);
  await button("Confirm and start").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Interrupted launch");
  await button("Retry unfinished steps").click();
  await expect.element(input).toBeVisible();
  expect(state.changes).toMatchObject([
    { type: "create", fields: { title: "Edited" }, ownerTeamId: team.id, requireAcceptance: true },
    { type: "create", fields: { priority: "high" } },
  ]);
  expect(state.calls).toHaveLength(3);
  expect(state.calls[1]?.key).toBe(state.calls[2]?.key);
  expect(state.calls[0]?.key).not.toBe(state.calls[1]?.key);
  expect(state.calls[1]?.revision).toBe("run-1");
});

it("saves without a run, opens the same task and starts it only after confirmation", async () => {
  using state = setup();
  await using _app = await state.open();
  await input.fill("Review saved work");
  await button("Preview tasks").click();
  await button("Save without running").click();
  await input.fill("Keep my next draft");
  await button("Prepare run").click();
  await expect.element(input).toHaveValue("Review saved work");
  await button("Cancel").click();
  await expect.element(input).toHaveValue("Keep my next draft");
  await input.fill("");
  await button("Prepare run").click();
  await button("Review follow-up").click();
  expect(state.calls).toEqual([]);
  await button("Confirm and start").click();
  await expect.element(button("Follow up")).toBeVisible();
  await page.getByRole("button", { name: /Review saved work/u }).click();
  await expect
    .poll(() => _app.router.state.location.search)
    .toMatchObject({
      project: PROJECT_ID,
      space: team.id,
      tab: "tasks",
      task: state.calls[0]?.team.taskId,
    });
  expect(state.calls).toHaveLength(1);
  expect(state.changes).toHaveLength(1);
});

it("answers status locally and consults with only the selected report, without a duplicate message", async () => {
  using state = setup();
  await using _app = await state.open();
  await input.fill("昨天交给你的几个任务怎么样了？");
  await button("Check progress").click();
  await expect.element(page.getByText("Live status · 0 matching tasks")).toBeVisible();
  expect(state.calls).toEqual([]);
  await button("Quote report").click();
  expect(_app.screen.container.textContent).not.toMatch(/COX_TEAM_RESULT|Other team/u);
  await input.fill("Advice?");
  await button("Ask for advice").click();
  expect(state.calls).toEqual([]);
  await button("Confirm consultation").click();
  await expect.element(input).toBeVisible();
  expect(state.changes).toMatchObject([{ type: "teamMessage", message: { kind: "note" } }]);
  expect(state.calls).toMatchObject([
    {
      action: "spaceTeam",
      displayText: "Advice?",
      team: { brief: expect.stringContaining("Real evidence") },
    },
  ]);
  expect(state.calls[0]?.team.brief).not.toMatch(/COX_TEAM_RESULT|Other team|Earlier request/u);
});

it("creates dependency links and starts only the first delivery in a sequence", async () => {
  using state = setup();
  await using _app = await state.open();
  await input.fill("先整理清单，再更新文档");
  await button("Preview tasks").click();
  await button("Confirm and start first").click();
  await expect.element(input).toBeVisible();
  expect(state.calls).toHaveLength(1);
  expect(state.changes).toMatchObject([
    { fields: { kind: "plan" } },
    { fields: { kind: "todo", planId: expect.any(String), dependsOn: [] } },
    {
      fields: {
        kind: "todo",
        planId: expect.any(String),
        dependsOn: [state.calls[0]?.team.taskId],
      },
    },
  ]);
});
